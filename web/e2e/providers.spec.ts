import { expect, test, type Page } from '@playwright/test'

const account = '0x1111111111111111111111111111111111111111'

async function wallets(page: Page, single = false) {
  await page.route('https://bsc-testnet.bnbchain.org/**', route => route.abort())
  await page.addInitScript(({ account, single }) => {
    const requests: string[] = []
    function wallet(name: string, rdns: string, address: string) {
      const events = new Map<string, Set<() => void>>()
      const provider = {
        isMetaMask: true,
        on(name: string, handler: () => void) {
          if (!events.has(name)) events.set(name, new Set())
          events.get(name)!.add(handler)
        },
        removeListener(name: string, handler: () => void) {
          events.get(name)?.delete(handler)
        },
        async request({ method, params }: { method: string, params?: Array<{ chainId?: string }> }) {
          requests.push(rdns + '/' + method)
          if (method === 'eth_requestAccounts') {
            // A slow wallet prompt: the test resolves it with window.releaseConnect().
            if (Reflect.get(window, 'holdConnect')) await new Promise(resolve => Reflect.set(window, 'releaseConnect', resolve))
            if (Reflect.get(window, 'rejectConnect')) throw Object.assign(Error('Rejected'), { code: 4001 })
            events.get('accountsChanged')?.forEach(fn => fn())
          }
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [address]
          if (method === 'eth_chainId') return Reflect.get(window, 'network') ?? '0x61'
          if (method === 'wallet_switchEthereumChain') {
            Reflect.set(window, 'switchedTo', params?.[0]?.chainId)
            if (Reflect.get(window, 'rejectSwitch')) throw Object.assign(Error('Rejected'), { code: 4001 })
            Reflect.set(window, 'network', '0x61')
            events.get('chainChanged')?.forEach(fn => fn())
            return null
          }
          if (method === 'eth_call') return '0x' + '0'.repeat(64)
          throw Error('Unexpected RPC ' + method)
        },
      }
      window.addEventListener(rdns, () => events.get('accountsChanged')?.forEach(fn => fn()))
      // The user picks another network in this wallet.
      window.addEventListener(rdns + ':chainChanged', () => events.get('chainChanged')?.forEach(fn => fn()))
      return { info: { name, rdns, uuid: crypto.randomUUID() }, provider }
    }
    const other = wallet('Binance Wallet', 'com.binance', '0x2222222222222222222222222222222222222222')
    const target = wallet('MetaMask', 'io.metamask', account)
    Object.assign(window, { requests, ethereum: single ? undefined : other.provider })
    window.addEventListener('eip6963:requestProvider', () => {
      const announce = (detail: unknown) => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }))
      announce({ info: { name: 'Invalid' }, provider: {} })
      if (!single) announce(other)
      announce(target)
      announce(target)
    })
  }, { account, single })
}

const calls = (page: Page) => page.evaluate(() => Reflect.get(window, 'requests') as string[])

for (const route of ['/connect', '/playground', '/fund.html']) {
  test(route + ' waits for explicit wallet choice and binds the selected provider only', async ({ page }) => {
    await wallets(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(route)
    const fund = route === '/fund.html'
    const connect = page.getByRole('button', { name: fund ? 'Connect or refresh' : 'Connect wallet', exact: true })
    const dialog = page.getByRole('dialog', { name: 'Choose a wallet' })
    await connect.click()
    expect(await calls(page)).toEqual([])
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('button', { name: /Binance Wallet/ })).toHaveCount(1)
    await expect(dialog.getByRole('button', { name: /MetaMask/ })).toHaveCount(1)
    await expect(dialog).toContainText('io.metamask')
    await expect(dialog).not.toContainText('Invalid')
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(connect).toBeEnabled()
    await expect(connect).toBeFocused({ timeout: 1000 })
    expect(await calls(page)).toEqual([])
    await connect.click()
    await dialog.getByRole('button', { name: /MetaMask/ }).click()
    const connected = fund ? page.getByText(account) : page.getByRole('button', { name: 'Disconnect ' + account })
    await expect(connected).toBeVisible()
    if (fund) await expect(page.locator('#mint')).toBeEnabled()
    if (route === '/playground') await page.locator('#amount').fill('1')
    const requests = await calls(page)
    expect(requests.filter(method => method.endsWith('/eth_requestAccounts'))).toEqual(['io.metamask/eth_requestAccounts'])
    expect(requests.every(method => method.startsWith('io.metamask/'))).toBe(true)
    await page.evaluate(() => window.dispatchEvent(new Event('com.binance')))
    await expect(connected).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new Event('io.metamask')))
    await expect(connected).toBeHidden()
    await expect(connect).toBeEnabled()
    if (fund) await expect(page.locator('#mint')).toBeDisabled()
    if (route === '/playground') await expect(page.locator('#amount')).toHaveValue('')
    expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
  })
}

test('one announced wallet connects in one click without window.ethereum', async ({ page }) => {
  await wallets(page, true)
  await page.goto('/employee')
  await page.getByRole('button', { name: 'Connect employee wallet' }).click()
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  await expect(page.getByRole('dialog')).toBeHidden()
  const requests = await calls(page)
  expect(requests.slice(0, 3)).toEqual(['io.metamask/eth_requestAccounts', 'io.metamask/eth_accounts', 'io.metamask/eth_chainId'])
  expect(requests.filter(method => method.endsWith('/eth_requestAccounts'))).toEqual(['io.metamask/eth_requestAccounts'])
  expect(requests.every(method => ['io.metamask/eth_requestAccounts', 'io.metamask/eth_accounts', 'io.metamask/eth_chainId'].includes(method))).toBe(true)
})

test('a rejected connection can be retried and a network switch stays with the chosen wallet', async ({ page }) => {
  await wallets(page)
  await page.goto('/connect')
  const connect = page.getByRole('button', { name: 'Connect wallet' })
  const target = page.getByRole('button', { name: /MetaMask/ })
  await page.evaluate(() => Reflect.set(window, 'rejectConnect', true))
  await connect.click()
  await target.click()
  await expect(page.getByRole('alert')).toContainText('Wallet request cancelled')
  await page.evaluate(() => {
    Reflect.set(window, 'rejectConnect', false)
    Reflect.set(window, 'network', '0x38')
  })
  await connect.click()
  await target.click()
  await expect(page.getByRole('alert')).toContainText('Wrong network')
  await page.getByRole('button', { name: 'Switch to BSC Testnet' }).click()
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  const requests = await calls(page)
  expect(requests).toContain('io.metamask/wallet_switchEthereumChain')
  expect(requests.every(method => method.startsWith('io.metamask/'))).toBe(true)
})

test('funding refresh preserves the old session on cancel and releases it when switching wallets', async ({ page }) => {
  await wallets(page)
  await page.goto('/fund.html')
  await page.click('#connect')
  await page.getByRole('button', { name: /MetaMask/ }).click()
  await expect(page.locator('#mint')).toBeEnabled()
  const before = await calls(page)
  await page.click('#connect')
  await page.getByRole('button', { name: 'Cancel' }).click()
  expect(await calls(page)).toEqual(before)
  await expect(page.locator('#mint')).toBeEnabled()
  await page.click('#connect')
  await page.getByRole('button', { name: /Binance Wallet/ }).click()
  await expect(page.locator('#account')).toHaveText('0x2222222222222222222222222222222222222222')
  await page.evaluate(() => window.dispatchEvent(new Event('io.metamask')))
  await expect(page.locator('#mint')).toBeEnabled()
  await page.evaluate(() => window.dispatchEvent(new Event('com.binance')))
  await expect(page.locator('#mint')).toBeDisabled()
  await expect(page.locator('#balance')).toBeEmpty()
})

test('a wrong-network wallet can be changed without switching its network', async ({ page }) => {
  await wallets(page)
  await page.goto('/connect')
  await page.evaluate(() => Reflect.set(window, 'network', '0x38'))
  await page.getByRole('button', { name: 'Connect wallet' }).click()
  await page.getByRole('button', { name: /Binance Wallet/ }).click()
  await expect(page.getByRole('alert')).toContainText('Wrong network')
  await page.getByRole('button', { name: 'Change wallet' }).click()
  await expect(page.getByRole('dialog', { name: 'Choose a wallet' })).toBeVisible({ timeout: 1000 })
  await page.keyboard.press('Escape')
  const change = page.getByRole('button', { name: 'Change wallet' })
  await expect(change).toBeFocused({timeout:1500})
  await change.click()
  await page.evaluate(() => Reflect.set(window, 'network', '0x61'))
  await page.getByRole('button', { name: /MetaMask/ }).click()
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  expect(await calls(page)).not.toContain('com.binance/wallet_switchEthereumChain')
})

test('funding dismisses stale picker on account change', async ({page}) => {
  await wallets(page)
  await page.goto('/fund.html')
  await page.click('#connect')
  await page.getByRole('button', {name:/MetaMask/}).click()
  await expect(page.locator('#mint')).toBeEnabled()
  await page.click('#connect')
  await page.evaluate(() => window.dispatchEvent(new Event('io.metamask')))
  await expect(page.getByRole('dialog')).toBeHidden({timeout:1500})
  await expect(page.locator('#mint')).toBeDisabled()
  await page.click('#connect')
  await page.getByRole('button', {name:/Binance Wallet/}).click()
  await expect(page.locator('#mint')).toBeEnabled()
})

// Phase E: /connect says connecting grants no permission to move funds, keeps remedies visible and returns focus after Escape.
for (const width of [390, 1440]) {
  test('connect explains permissions, highlights the matching remedy and Escape returns focus at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await wallets(page)
    await page.goto('/connect')
    await expect(page.getByRole('heading', { name: 'Connect a test wallet' })).toBeVisible()
    await expect(page.getByText('Connecting grants no permission to move funds.')).toBeVisible()
    const help = page.getByRole('region', { name: 'If connecting fails' })
    for (const title of ['Request rejected', 'Wallet locked or no popup', 'Wrong network', 'No wallet found']) {
      await expect(help.getByText(title, { exact: true })).toBeVisible()
    }
    await expect(help.locator('li.is-current')).toHaveCount(0)
    const connect = page.getByRole('button', { name: 'Connect wallet', exact: true })
    await connect.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Choose a wallet' })
    await expect(dialog).toContainText('not permission to move funds')
    await expect(dialog.getByRole('button', { name: /MetaMask/ })).toContainText('Announced as io.metamask')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(connect).toBeFocused({ timeout: 1000 })
    expect(await calls(page)).toEqual([])
    // A rejection highlights its remedy next to the alert.
    await page.evaluate(() => Reflect.set(window, 'rejectConnect', true))
    await connect.click()
    await dialog.getByRole('button', { name: /MetaMask/ }).click()
    await expect(page.getByRole('alert')).toContainText('Wallet request cancelled')
    await expect(help.locator('li.is-current')).toHaveCount(1)
    await expect(help.locator('li.is-current')).toContainText('Request rejected')
    // A wrong network highlights the network remedy and offers Change wallet.
    await page.evaluate(() => { Reflect.set(window, 'rejectConnect', false); Reflect.set(window, 'network', '0x38') })
    await connect.click()
    await dialog.getByRole('button', { name: /Binance Wallet/ }).click()
    await expect(page.getByRole('alert')).toContainText('Wrong network')
    await expect(help.locator('li.is-current')).toContainText('Wrong network')
    await expect(page.getByRole('button', { name: 'Change wallet' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

test('connect highlights the missing-extension remedy without any wallet', async ({ page }) => {
  await page.goto('/connect')
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('injected wallet')
  await expect(page.getByRole('region', { name: 'If connecting fails' }).locator('li.is-current')).toContainText('No wallet found')
})

// BUG-R01: the picker closed while the control that opened it was disabled (busy), so the browser could not return
// focus to it and focus fell to <body>. A successful connection then removes or relabels that control.
// Only the employer tools chunk is replaced, so the connected payroll form renders without RPC.
async function employerTools(page: Page) {
  await page.route('**/assets/payrollChain-*.js', route => route.fulfill({ contentType: 'text/javascript',
    body: 'export function createPayrollClient() { return { close() {}, async operator() { return false }, operatorUntil() {} } }' }))
}

// Tag and accessible text of document.activeElement, so a failure shows where focus went (BODY when lost).
const focusedOn = (page: Page) => page.evaluate(() => {
  const active = document.activeElement
  if (!active || active === document.body) return 'BODY'
  return active.tagName.toLowerCase() + ': ' + (active.getAttribute('aria-label') ?? active.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 48)
})

// Keyboard only: Tab through the open picker to one of its buttons and press Enter.
async function choose(page: Page, name: RegExp | string) {
  const dialog = page.getByRole('dialog', { name: 'Choose a wallet' })
  await expect(dialog).toBeVisible()
  const choice = dialog.getByRole('button', { name })
  for (let i = 0; i < 4 && !await choice.evaluate(node => node === document.activeElement); i++) await page.keyboard.press('Tab')
  await expect(choice).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
}

const heading = (page: Page, name: string) => page.getByRole('heading', { name, level: 1, exact: true })
const historyLink = (page: Page) => page.getByRole('main').getByRole('link', { name: 'Payroll history', exact: true })

// Focus is on the visible page heading, still there 1.5 s later, and the next Tab continues into the page.
async function landsOn(page: Page, name: string, next: ReturnType<Page['locator']>) {
  await expect.poll(() => focusedOn(page)).toBe('h1: ' + name)
  await expect(heading(page, name)).toBeFocused()
  await expect(heading(page, name)).toBeInViewport()
  await page.waitForTimeout(1500)
  expect(await focusedOn(page)).toBe('h1: ' + name)
  await page.keyboard.press('Tab')
  await expect(next).toBeFocused()
}

async function onlyChosenWallet(page: Page, connects = 1) {
  const requests = await calls(page)
  expect(requests.filter(method => method.endsWith('/eth_requestAccounts'))).toEqual(Array(connects).fill('io.metamask/eth_requestAccounts'))
  expect(requests.every(method => method.startsWith('io.metamask/'))).toBe(true)
}

async function startOnNewPayroll(page: Page, single = false) {
  await wallets(page, single)
  await employerTools(page)
  await page.goto('/app/payroll/new')
}

for (const [opener, width] of [['Connect wallet', 390], ['Connect wallet', 1440], ['Connect employer wallet', 1440]] as const) {
  test(`BUG-R01 choosing MetaMask with Enter from ${opener} lands on the New payroll heading at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await startOnNewPayroll(page)
    await page.getByRole('button', { name: opener, exact: true }).focus()
    await page.keyboard.press('Enter')
    await choose(page, /MetaMask/)
    await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
    await expect(page.getByLabel('Payroll month')).toBeEditable()
    await landsOn(page, 'New payroll', historyLink(page))
    await page.keyboard.press('Tab')
    await expect(page.getByLabel('Payroll month')).toBeFocused()
    await onlyChosenWallet(page)
  })
}

test('BUG-R01 Escape and Cancel return focus to Connect wallet on New payroll without contacting a wallet', async ({ page }) => {
  await startOnNewPayroll(page)
  const connect = page.getByRole('button', { name: 'Connect wallet', exact: true })
  await connect.focus()
  for (const close of ['Escape', 'Cancel']) {
    await page.keyboard.press('Enter')
    if (close === 'Cancel') await choose(page, 'Cancel')
    else {
      await expect(page.getByRole('dialog', { name: 'Choose a wallet' })).toBeVisible()
      await page.keyboard.press('Escape')
    }
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect.poll(() => focusedOn(page)).toBe('button: Connect wallet')
    await expect(connect).toBeFocused()
  }
  await page.waitForTimeout(1500)
  await expect(connect).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Connect employer wallet', exact: true })).toBeFocused()
  expect(await calls(page)).toEqual([])
})

test('BUG-R01 a rejected wallet request returns focus to Connect wallet for a keyboard retry', async ({ page }) => {
  await startOnNewPayroll(page)
  await page.evaluate(() => Reflect.set(window, 'rejectConnect', true))
  const connect = page.getByRole('button', { name: 'Connect wallet', exact: true })
  await connect.focus()
  await page.keyboard.press('Enter')
  await choose(page, /MetaMask/)
  await expect(page.getByRole('alert')).toContainText('Wallet request cancelled')
  await expect.poll(() => focusedOn(page)).toBe('button: Connect wallet')
  await expect(connect).toBeFocused()
  await page.evaluate(() => Reflect.set(window, 'rejectConnect', false))
  await page.keyboard.press('Enter')
  await choose(page, /MetaMask/)
  await landsOn(page, 'New payroll', historyLink(page))
  await onlyChosenWallet(page, 2)
})

test('BUG-R01 a wrong network keeps focus on Switch to BSC Testnet, and switching lands on the heading', async ({ page }) => {
  await startOnNewPayroll(page)
  await page.evaluate(() => Reflect.set(window, 'network', '0x38'))
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).focus()
  await page.keyboard.press('Enter')
  await choose(page, /MetaMask/)
  await expect(page.getByRole('alert')).toContainText('Wrong network')
  await expect.poll(() => focusedOn(page)).toBe('button: Switch to BSC Testnet')
  await expect(page.getByRole('button', { name: 'Switch to BSC Testnet', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  await landsOn(page, 'New payroll', historyLink(page))
  expect(await calls(page)).toContain('io.metamask/wallet_switchEthereumChain')
  await onlyChosenWallet(page)
})

test('BUG-R01 Change wallet after a wrong network lands on the heading once the other wallet connects', async ({ page }) => {
  await startOnNewPayroll(page)
  await page.evaluate(() => Reflect.set(window, 'network', '0x38'))
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).focus()
  await page.keyboard.press('Enter')
  await choose(page, /Binance Wallet/)
  await expect(page.getByRole('alert')).toContainText('Wrong network')
  await page.getByRole('button', { name: 'Change wallet', exact: true }).focus()
  await page.evaluate(() => Reflect.set(window, 'network', '0x61'))
  await page.keyboard.press('Enter')
  await choose(page, /MetaMask/)
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  await landsOn(page, 'New payroll', historyLink(page))
  const requests = await calls(page)
  expect(requests.filter(method => method.endsWith('/eth_requestAccounts'))).toEqual(['com.binance/eth_requestAccounts', 'io.metamask/eth_requestAccounts'])
  expect(requests.some(method => method.endsWith('/wallet_switchEthereumChain'))).toBe(false)
})

test('BUG-R01 a control focused while a slow wallet prompt is open keeps focus after connecting', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await startOnNewPayroll(page)
  await page.evaluate(() => Reflect.set(window, 'holdConnect', true))
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).focus()
  await page.keyboard.press('Enter')
  await choose(page, /MetaMask/)
  await page.waitForFunction(() => Boolean(Reflect.get(window, 'releaseConnect')))
  // While the wallet prompt is open the user Tabs on: skip link, then the first sidebar link.
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  const home = page.getByRole('complementary').getByRole('link', { name: 'VeilPay home' })
  await expect(home).toBeFocused()
  await page.evaluate(() => Reflect.get(window, 'releaseConnect')())
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  await expect(page.getByLabel('Payroll month')).toBeEditable()
  await page.waitForTimeout(1500)
  await expect(home).toBeFocused()
  await onlyChosenWallet(page)
})

test('BUG-R01 following a sidebar link while the wallet prompt is open keeps focus on that link', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await startOnNewPayroll(page)
  await page.evaluate(() => Reflect.set(window, 'holdConnect', true))
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).focus()
  await page.keyboard.press('Enter')
  await choose(page, /MetaMask/)
  await page.waitForFunction(() => Boolean(Reflect.get(window, 'releaseConnect')))
  const employees = page.getByRole('complementary').getByRole('link', { name: 'Employees', exact: true })
  await employees.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/app\/employees$/)
  await page.evaluate(() => Reflect.get(window, 'releaseConnect')())
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Import CSV' })).toBeVisible()
  await page.waitForTimeout(1500)
  await expect(employees).toBeFocused()
  await onlyChosenWallet(page)
})

test('BUG-R01 going Back while the wallet prompt is open lands on the heading of the page shown, never a removed one', async ({ page }) => {
  await wallets(page)
  await employerTools(page)
  await page.goto('/app')
  await page.getByRole('main').getByRole('link', { name: 'Create payroll' }).click()
  await expect(page).toHaveURL(/\/app\/payroll\/new$/)
  await page.evaluate(() => Reflect.set(window, 'holdConnect', true))
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).focus()
  await page.keyboard.press('Enter')
  await choose(page, /MetaMask/)
  await page.waitForFunction(() => Boolean(Reflect.get(window, 'releaseConnect')))
  await page.goBack()
  await expect(page).toHaveURL(/\/app$/)
  await expect(heading(page, 'New payroll')).toHaveCount(0)
  await page.evaluate(() => Reflect.get(window, 'releaseConnect')())
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  await landsOn(page, 'Payroll overview', page.getByRole('link', { name: 'My payroll history' }))
  await onlyChosenWallet(page)
})

for (const opener of ['Connect wallet', 'Connect employer wallet']) {
  test(`BUG-R01 a single announced wallet connects from ${opener} without a picker and lands on the New payroll heading`, async ({ page }) => {
    await startOnNewPayroll(page, true)
    await page.getByRole('button', { name: opener, exact: true }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
    await expect(page.getByLabel('Payroll month')).toBeEditable()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await landsOn(page, 'New payroll', historyLink(page))
    await onlyChosenWallet(page)
  })
}

// Shared wallet code: the other workspace routes land on their page heading too.
for (const [route, opener, landing, next] of [
  ['/connect', 'Connect wallet', 'Payroll overview', 'My payroll history'],
  ['/app', 'Connect wallet', 'Payroll overview', 'My payroll history'],
  ['/employee', 'Connect employee wallet', 'Employee portal', 'Employer address'],
] as const) {
  test(`BUG-R01 choosing MetaMask with Enter on ${route} lands on the ${landing} heading`, async ({ page }) => {
    await wallets(page)
    await page.goto(route)
    await page.getByRole('button', { name: opener, exact: true }).focus()
    await page.keyboard.press('Enter')
    await choose(page, /MetaMask/)
    await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
    if (route === '/connect') await expect(page).toHaveURL(/\/app$/)
    await landsOn(page, landing, route === '/employee' ? page.getByLabel(next) : page.getByRole('link', { name: next }))
    await onlyChosenWallet(page)
  })
}

// /playground has its own wallet code (main.tsx) around the same picker.
test('BUG-R01 on /playground a rejection returns focus to Connect wallet and choosing MetaMask lands on the heading', async ({ page }) => {
  await wallets(page)
  await page.goto('/playground')
  const connect = page.getByRole('button', { name: 'Connect wallet', exact: true })
  await page.evaluate(() => Reflect.set(window, 'rejectConnect', true))
  await connect.focus()
  await page.keyboard.press('Enter')
  await choose(page, /MetaMask/)
  await expect(page.getByRole('alert').filter({ hasText: 'Wallet request cancelled' })).toBeVisible()
  await expect.poll(() => focusedOn(page)).toBe('button: Connect wallet')
  await expect(connect).toBeFocused()
  await page.evaluate(() => Reflect.set(window, 'rejectConnect', false))
  await page.keyboard.press('Enter')
  await choose(page, /MetaMask/)
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  await landsOn(page, 'Privacy playground', page.getByRole('navigation', { name: 'On this page' }).getByRole('link', { name: 'Demo' }))
  await onlyChosenWallet(page, 2)
})

// Handoff 4 X-04 (simulated): MetaMask on Sepolia (0xaa36a7) is blocked everywhere until it switches to BSC Testnet.
const sepolia = '0xaa36a7'
const storageEmpty = async (page: Page) => expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])

test('X-04 Sepolia on /connect shows Wrong network, a rejected switch stays blocked and retryable, Switch reconnects the same account', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await wallets(page)
  await page.goto('/connect')
  await page.evaluate(network => Reflect.set(window, 'network', network), sepolia)
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.getByRole('button', { name: /MetaMask/ }).click()
  const alert = page.getByRole('alert')
  const switcher = page.getByRole('button', { name: 'Switch to BSC Testnet', exact: true })
  const connected = page.getByRole('button', { name: 'Disconnect ' + account })
  await expect(alert).toContainText('Wrong network')
  await expect(switcher).toBeVisible()
  await expect(connected).toHaveCount(0)
  await expect(page).toHaveURL(/\/connect$/)
  // Rejecting the switch request in the wallet keeps the app blocked, on the same network, with Switch still offered.
  await page.evaluate(() => Reflect.set(window, 'rejectSwitch', true))
  await switcher.click()
  await expect(alert).toContainText('cancelled')
  await expect(switcher).toBeVisible()
  await expect(switcher).toBeEnabled()
  await expect(connected).toHaveCount(0)
  await expect(page).toHaveURL(/\/connect$/)
  expect(await page.evaluate(() => Reflect.get(window, 'network'))).toBe(sepolia)
  // Retry: the switch asks for chain 0x61 and the same account is connected.
  await page.evaluate(() => Reflect.set(window, 'rejectSwitch', false))
  await switcher.click()
  await expect(page).toHaveURL(/\/app$/)
  await expect(connected).toBeVisible()
  expect(await page.evaluate(() => [Reflect.get(window, 'switchedTo'), Reflect.get(window, 'network')])).toEqual(['0x61', '0x61'])
  await expect(alert).toHaveCount(0)
  await onlyChosenWallet(page)
  const switches = (await calls(page)).filter(method => method.endsWith('/wallet_switchEthereumChain'))
  expect(switches).toEqual(['io.metamask/wallet_switchEthereumChain', 'io.metamask/wallet_switchEthereumChain'])
  expect(page.url()).not.toContain(account.slice(2))
  await storageEmpty(page)
})

test('X-04 on Sepolia payroll stays blocked, and a network change mid-session clears the draft instead of restoring it', async ({ page }) => {
  await startOnNewPayroll(page)
  await page.evaluate(network => Reflect.set(window, 'network', network), sepolia)
  const connectWallet = async () => {
    await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
    await page.getByRole('button', { name: /MetaMask/ }).click()
  }
  await connectWallet()
  await expect(page.getByRole('alert')).toContainText('Wrong network')
  for (const name of ['Payroll month', 'Confidential budget · cUSDCMock', 'Recipient address']) await expect(page.getByLabel(name, { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Review payroll|Import CSV/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Switch to BSC Testnet', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  await page.getByLabel('Confidential budget · cUSDCMock').fill('50')
  await page.getByLabel('Recipient address').fill('0x' + '4'.repeat(40))
  // The user selects Sepolia in the wallet while the draft is open.
  await page.evaluate(network => {
    Reflect.set(window, 'network', network)
    window.dispatchEvent(new Event('io.metamask:chainChanged'))
  }, sepolia)
  await expect(page.getByRole('alert')).toContainText('Wallet changed')
  await expect(page.getByLabel('Payroll month')).toHaveCount(0)
  await connectWallet()
  await expect(page.getByRole('alert')).toContainText('Wrong network')
  await expect(page.getByLabel('Payroll month')).toHaveCount(0)
  await page.getByRole('button', { name: 'Switch to BSC Testnet', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  // Back on 0x61 with the same account: the earlier draft is not restored.
  await expect(page.getByLabel('Payroll month')).toBeEditable()
  await expect(page.getByLabel('Confidential budget · cUSDCMock')).toHaveValue('')
  await expect(page.getByLabel('Recipient address')).toHaveValue('')
  await onlyChosenWallet(page, 2)
  await storageEmpty(page)
})

test('X-04 on Sepolia the employee portal offers no lookup or decryption until it switches to 0x61', async ({ page }) => {
  await wallets(page)
  await page.route('https://bsc-testnet-rpc.publicnode.com/**', route => route.abort())
  await page.goto('/employee')
  await page.evaluate(network => Reflect.set(window, 'network', network), sepolia)
  await page.getByRole('button', { name: 'Connect employee wallet', exact: true }).click()
  await page.getByRole('button', { name: /MetaMask/ }).click()
  await expect(page.getByRole('alert')).toContainText('Wrong network')
  await expect(page.getByLabel('Employer address')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Find payslip|Decrypt payslip/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Switch to BSC Testnet', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Disconnect ' + account })).toBeVisible()
  await expect(page.getByLabel('Employer address')).toHaveValue('')
  await expect(page.getByRole('button', { name: 'Find payslip' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Decrypt payslip' })).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'switchedTo'))).toBe('0x61')
  await onlyChosenWallet(page)
  await storageEmpty(page)
})
