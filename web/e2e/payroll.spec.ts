import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

const deployment = JSON.parse(readFileSync(new URL('../../deployments/97-batch.json', import.meta.url), 'utf8'))
const key = 'veilpay.97.payroll'
const batch = '/app/payroll'
const month = '2027-01'
const roster = ['1', '2', '3'].map(n => '0x' + n.repeat(40))
const csv = 'name,address,salary\r\n' + roster.map((r, i) => 'Sample ' + i + ',' + r + ',' + [40, 35, 25][i]).join('\r\n')
const hash = '0x' + 'a'.repeat(64)
const fixture = (text: string) => ({ name: 'team.csv', mimeType: 'text/csv', buffer: Buffer.from(text) })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const connect = (page: Page) => button(page, 'Connect wallet').click()
const storage = (page: Page) => page.evaluate(() => [JSON.stringify(sessionStorage), JSON.stringify(localStorage)])

// Replace just the dynamically imported adapter in this isolated Playwright context.
// The production UI, router, wallet listener, form, recovery and storage are real.
async function simulation(page: Page) {
  await page.addInitScript(() => {
    const listeners = new Map<string, () => void>()
    Object.assign(window, { ethereum: {
      on: (name: string, handler: () => void) => listeners.set(name, handler),
      removeListener: (name: string) => listeners.delete(name),
      request: async ({method}: {method: string}) => {
        if (method === 'eth_accounts' || method === 'eth_requestAccounts') return ['0x' + '9'.repeat(40)]
        if (method === 'eth_chainId') return '0x61'
        throw Error('Unexpected wallet request')
      },
    } })
    for (const name of ['accountsChanged', 'chainChanged', 'disconnect']) {
      window.addEventListener(name, () => listeners.get(name)?.())
    }
  })
  await page.route('**/assets/payrollChain-*.js', route => route.fulfill({
    contentType: 'text/javascript', body: `
      const hash = '${hash}'
      const rows = [{ recipient:'${roster[0]}', salary:12345678n, paid:0n }]
      let run = { period:202612, rows, budget:15000000n, locked:false }
      let granted = false
      let grantedUntil = undefined
      window.submitted = []
      export function createPayrollClient() {
        return {
          close() {},
          async load(period) {
            // History rows (Phase E): one locked month and one month whose state cannot be read.
            if (window.pauseStatus && period === 202612) {
              window.pauseStatus = false
              await new Promise(resolve => window.finishStatus = resolve)
              run.locked = true
            }
            if (window.manyRuns && period === 202702) throw Error('rpc')
            if (window.manyRuns && period === 202701) return { period, recipients:['${roster[1]}'], locked:true, fingerprint:hash }
            if (period !== run.period) return null
            return { period, recipients:run.rows.map(r=>r.recipient), locked:run.locked, fingerprint:hash }
          },
          async decrypt(data) {
            if (window.delay) await new Promise(resolve => window.resume = resolve)
            const totalSalary = run.rows.reduce((s, r) => s + r.salary, 0n)
            const totalPaid = run.rows.reduce((s, r) => s + r.paid, 0n)
            return structuredClone({ ...data, ...run, block: 148940600n, totalSalary, totalPaid, valid: totalSalary <= run.budget })
          },
          async block() { return 148940600n },
          async history(from, to) {
            if (to - from > 999n || to < from || from < 148938552n) throw Error('Invalid bounds')
            if (window.manyRuns) return [{period:202612, hash, block:148938666n},
              {period:202701, hash:'0x' + 'b'.repeat(64), block:148940100n}, {period:202702, hash:'0x' + 'c'.repeat(64), block:148940200n}]
            return from > 148939000n ? [] : [{period:202612, hash, block:148938666n}]
          },
          async operator() { if (window.revokeOnChain) granted = false; if (!granted) grantedUntil = undefined; return granted },
          operatorUntil() { return grantedUntil },
          async treasury() { return { block: 148940600n, bnb: 99_646_014_200_000_000n, usdc: 10_000_000n, handle: hash } },
          async send(action, ready) {
            if (action.kind === "settle" && window.expired) { granted=false; grantedUntil=undefined; throw Error("Expired") }
            ready()
            if (window.failure === 'reject') throw { code:4001 }
            if (window.failure === 'lost') throw Error('Do not expose wallet errors')
            window.submitted.push(action.kind)
            if (action.draft) run = {...action.draft, locked:false, rows:action.draft.rows.map(r => ({ ...r, paid:0n }))}
            if (action.kind === 'increase') run.budget = action.budget
            if (action.kind === 'grant') { granted = true; grantedUntil = Math.floor(Date.now() / 1000) + 600 }
            if (action.kind === 'revoke') { granted = false; grantedUntil = undefined }
            if (action.kind === 'settle') {
              for (const row of run.rows) {
                if (action.recipients.includes(row.recipient) && (run.locked || row.salary !== 25000000n)) row.paid = row.salary
              }
              run.locked = true
            }
            return hash
          },
          async receipt() { return window.failure === 'pending' ? 'pending' : 'success' },
        }
      }`,
  }))
}

async function prepare(page: Page) {
  await simulation(page)
  await page.goto(batch + '/new')
  await connect(page)
  await page.getByLabel('Payroll month').fill(month)
  await page.getByLabel('Confidential budget').fill('99')
  await page.getByLabel('Employee CSV').setInputFiles(fixture(csv))
  await expect(page.getByLabel('Recipient address')).toHaveCount(3)
}

async function approve(page: Page, start: string, confirm: string) {
  await button(page, start).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await button(page, confirm).click()
  await expect(page.getByRole('dialog')).not.toBeVisible()
}

for (const width of [390, 768, 1440]) {
  test('employee CSV, local roster and review at ' + width, async ({page}) => {
    await page.setViewportSize({width, height: 860})
    await prepare(page)
    await page.getByLabel('Employee CSV').setInputFiles(fixture(csv.replace(roster[1],roster[0])))
    await expect(page.getByRole('alert')).toContainText('Row 3')
    await expect(page.getByLabel('Recipient address').nth(1)).toHaveValue(roster[1])
    const templateLink = page.getByRole('link', {name:'CSV template'})
    await expect(templateLink).toHaveAttribute('download','veilpay-employees.csv')
    const templateHref = await templateLink.getAttribute('href')
    const templateCsv = decodeURIComponent(templateHref!.replace('data:text/csv;charset=utf-8,', ''))
    const templateLines = templateCsv.trimEnd().split('\r\n')
    expect(templateLines).toHaveLength(2)
    expect(templateLines[0]).toBe('name,address,salary')
    expect(templateLines[1]).toContain('0xREPLACE_WITH_TEST_WALLET_ADDRESS')
    // Importing the template unchanged is rejected safely and preserves the existing roster (BUG-010)
    await page.getByLabel('Employee CSV').setInputFiles(fixture(templateCsv))
    await expect(page.getByRole('alert')).toContainText('Row 2')
    await expect(page.getByLabel('Recipient address').nth(1)).toHaveValue(roster[1])
    // Total salary displays at least two decimal places and neutral workspace caption (BUG-011, BUG-012)
    await expect(page.locator('.pay-summary strong')).toHaveText('100.00 cUSDCMock')
    await expect(page.locator('.page-title .caption')).toHaveText('Payroll workspace')
    await expect(page.getByText('Employer workspace')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    if (width < 960) await button(page,'Open menu').click()
    await page.getByRole('link', {name:'Employees',exact:true}).click()
    await expect(page.getByLabel('Recipient address').nth(2)).toHaveValue(roster[2])
    await button(page, 'Continue to payroll').click()
    await button(page, 'Review payroll').click()
    await expect(page.getByRole('dialog')).toContainText('Over budget')
    await expect(page.getByRole('dialog')).toContainText(roster[2])
    await page.keyboard.press('Escape')
    expect(await storage(page)).toEqual(['{}','{}'])
    await button(page, 'Remove employee 3').click()
    await expect(page.getByLabel('Recipient address')).toHaveCount(2)
    await button(page, 'Add employee').click()
    await expect(page.getByLabel('Recipient address').nth(2)).toHaveValue('')
    await page.evaluate(() => window.dispatchEvent(new Event('chainChanged')))
    await expect(page.getByRole('alert')).toContainText('Wallet changed')
    await connect(page)
    await expect(page.getByLabel('Recipient address')).toHaveCount(1)
    await expect(page.getByLabel('Confidential budget')).toHaveValue('')
  })
}

test('mobile payroll validation focuses and describes the exact field without changing its label', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844})
  await simulation(page)
  await page.goto('/app/employees')
  await connect(page)
  await page.getByLabel('Employee CSV').setInputFiles(fixture(csv))
  await expect(page.getByLabel('Recipient address')).toHaveCount(3)
  const next = button(page, 'Continue to payroll')
  const review = button(page, 'Review payroll')
  const alert = page.getByRole('alert')
  const invalid = page.locator('input[aria-invalid="true"]')
  async function checkField(label: string, bad: string, good: string, message: RegExp, row?: number) {
    const field = page.getByLabel(label, {exact:true}).nth(row ?? 0)
    await field.fill(bad)
    await (row === undefined ? review : next).click()
    await expect(field).toBeFocused()
    await expect(field).toBeInViewport({ratio: 1})
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(invalid).toHaveCount(1)
    await expect(field).toHaveAccessibleDescription(message)
    await expect(alert).toBeInViewport({ratio: 1})
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await field.fill(good)
    await expect(invalid).toHaveCount(0)
    await expect(field).not.toHaveAttribute('aria-describedby')
    await expect(alert).toHaveCount(0)
  }
  await checkField('Recipient address', 'wrong', roster[0], /Row 1 .*another test wallet/, 0)
  await checkField('Recipient address', roster[0], roster[1], /Row 2 .*already appears/, 1)
  await checkField('Name (optional)', 'Hidden\u200B', 'Sample 1', /Row 2 .*control characters/, 1)
  await checkField('Salary · cUSDCMock', '1.0000001', '40', /Row 1 .*decimal/, 0)
  await checkField('Salary · cUSDCMock', '18446744073709.551615', '35', /total exceeds/, 1)
  await checkField('Salary · cUSDCMock', '', '25', /Row 3 .*amount/, 2)
  await next.click()
  await checkField('Payroll month', '', month, /valid month/)
  await checkField('Confidential budget · cUSDCMock', '0', '100', /Budget .*amount/)
  await review.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(await storage(page)).toEqual(['{}','{}'])
})

test('mobile payroll CSV failure stays by Import CSV and leaves the roster valid', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844})
  await prepare(page)
  const importer = button(page, 'Import CSV')
  const chooser = page.waitForEvent('filechooser')
  await importer.click()
  await (await chooser).setFiles(fixture(csv.replace(roster[1], roster[0])))
  const alert = page.getByRole('alert')
  await expect(alert).toContainText('Row 3')
  await expect(alert).toBeInViewport({ratio: 1})
  await expect(importer).toBeFocused()
  await expect(importer).toHaveAccessibleDescription(/Row 3 .*already appears/)
  await expect(page.locator('input[aria-invalid="true"]')).toHaveCount(0)
  await expect(page.getByLabel('Recipient address').nth(1)).toHaveValue(roster[1])
  const invalidRows = ['name,address,salary', 'A,0x123,1', 'B,' + roster[1] + ',-1', 'C,' + roster[2] + ',0.1234567']
  await page.getByLabel('Employee CSV').setInputFiles(fixture(invalidRows.join('\n')))
  await expect(alert).toContainText(/Row 2 .*address.*Row 3 .*positive.*Row 4 .*six decimal/s)
  await expect(importer).toHaveAccessibleDescription(/Row 2 .*Row 3 .*Row 4/)
  await expect(importer).toBeFocused()
  await expect(alert).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  for (const [i, address] of roster.entries()) await expect(page.getByLabel('Recipient address').nth(i)).toHaveValue(address)
  await expect(page.locator('.pay-summary')).toContainText('100.00')
  await page.getByLabel('Employee CSV').setInputFiles(fixture(csv))
  await expect(alert).toHaveCount(0)
  await expect(importer).not.toHaveAttribute('aria-describedby')
  await button(page, 'Review payroll').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  expect(await storage(page)).toEqual(['{}','{}'])
})

test('review, create, update, budget guard, grant, reconcile partial payment, retry and revoke', async ({page}) => {
  await prepare(page)
  await approve(page,'Review payroll','Encrypt and create')
  await expect(page).toHaveURL(/payroll\/202701$/)
  await button(page,'Decrypt payroll').click()
  await expect(page.getByText(/Over budget by 1\.00 cUSDCMock/)).toBeVisible()
  await expect(page.getByText(/Settlement blocked/)).toBeVisible()
  await expect(button(page,'Settle payroll')).toHaveCount(0)
  await button(page,'Edit draft').click()
  await expect(page.getByLabel('Payroll month')).toBeDisabled()
  await page.getByLabel('Confidential budget').fill('98')
  await approve(page,'Review payroll','Encrypt and update')
  await button(page,'Decrypt payroll').click()
  const raiseInput = page.getByLabel('New total budget')
  await raiseInput.fill('90')
  await button(page,'Raise budget').click()
  await expect(raiseInput).toBeFocused()
  await expect(raiseInput).toHaveAttribute('aria-invalid', 'true')
  await expect(raiseInput).toHaveAccessibleDescription(/above the current/)
  await expect(page.getByRole('alert')).toContainText('above the current')
  await raiseInput.fill('100')
  await expect(raiseInput).not.toHaveAttribute('aria-invalid')
  await approve(page,'Raise budget','Encrypt and raise budget')
  await button(page,'Decrypt payroll').click()
  await approve(page,'Grant access · 10 min','Confirm grant')
  await expect(page.getByText(/Active for the payroll contract at last check\. The last grant receipt seen in this tab listed an expiry of \d{2}:\d{2} UTC\./)).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(3)
  await approve(page,'Settle payroll','Confirm settlement')
  await expect(page.getByText('Receipt confirmed.', {exact:false})).toBeVisible()
  await expect(page.getByText(/Partially paid/)).toHaveCount(0)
  await button(page,'Decrypt payroll').click()
  await expect(page.getByText(/75% paid/)).toBeVisible()
  await expect(page.getByText(/Partially paid/)).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(1)
  await expect(button(page,'Edit draft')).toHaveCount(0)
  await approve(page,'Retry settlement','Confirm settlement')
  await button(page,'Decrypt payroll').click()
  await expect(page.getByText(/100% paid/)).toBeVisible()
  await expect(page.getByText(/Paid in full/)).toBeVisible()
  await expect(button(page,'Retry settlement')).toHaveCount(0)
  await expect(button(page,'Raise budget')).toHaveCount(0)
  await expect(page.getByLabel('New total budget')).toHaveCount(0)
  await approve(page,'Revoke access','Confirm revoke')
  await expect(page.getByText(/Inactive/)).toBeVisible()
  const block = page.getByText('Payroll checked at block 148,940,600.', { exact: true })
  await button(page, 'Hide amounts').click()
  await expect(block).toHaveCount(0)
  await button(page, 'Decrypt payroll').click()
  await expect(page.getByText(/100% paid/)).toBeVisible()
  await expect(block).toBeVisible()
  await expect(page.locator('.pay-verified')).toContainText('Operator access revoked')
  await button(page, 'Reload month').click()
  await expect(block).toHaveCount(0)
  expect(await page.evaluate(() => Reflect.get(window, 'submitted'))).toEqual(['create','update','increase','grant','settle','settle','revoke'])
  expect(await storage(page)).toEqual(['{}','{}'])
})

test('history paging, exact lookup and a stale private response after account change', async ({page}) => {
  await simulation(page)
  await page.goto(batch)
  await connect(page)
  await expect(page.getByText(/No runs created/)).toBeVisible()
  await button(page,'Older blocks').click()
  await expect(page.getByText('December 2026')).toBeVisible()
  await button(page,'Newer blocks').click()
  await page.getByLabel('Payroll month').fill('2026-12')
  await button(page,'Load month').click()
  await page.evaluate(() => Reflect.set(window,'delay',true))
  await button(page,'Decrypt payroll').click()
  await page.waitForFunction(() => Reflect.get(window,'resume'))
  await page.evaluate(() => window.dispatchEvent(new Event('accountsChanged')))
  await expect(page.getByRole('alert')).toContainText('Wallet changed')
  await connect(page)
  await page.evaluate(() => Reflect.get(window,'resume')())
  await expect(button(page,'Decrypt payroll')).toBeVisible()
  await expect(page.getByText('12.345678')).toHaveCount(0)
  await page.evaluate(() => Reflect.set(window,'delay',false))
  await expect(page.getByRole('group', { name: 'Encrypted budget check' })).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 850 })
  await button(page,'Decrypt payroll').click()
  await expect(page.getByText('12.345678').first()).toBeVisible()
  await expect(page.getByText(/Within budget · 2\.654322 cUSDCMock headroom/)).toBeVisible()
  await expect(page.getByText('0% paid', {exact:true})).toBeVisible()
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('#root')).toBeHidden()
  await page.emulateMedia({ media: 'screen' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await button(page,'Hide amounts').click()
  await expect(page.getByRole('group', { name: 'Encrypted budget check' })).toHaveCount(0)
  await expect(page.getByText('12.345678')).toHaveCount(0)
})

test('rejection, lost response, manual reconciliation, pending hash and receipt after reload', async ({page}) => {
  await prepare(page)
  for (const failure of ['reject','lost']) {
    await page.evaluate(failure => Reflect.set(window,'failure',failure),failure)
    await approve(page,'Review payroll','Encrypt and create')
    if (failure === 'reject') {
      await expect(page.getByRole('alert')).toContainText('cancelled')
      expect(await storage(page)).toEqual(['{}','{}'])
    }
  }
  await expect(button(page,'Review payroll')).toBeDisabled()
  await expect(page.getByRole('alert')).not.toContainText('Do not expose')
  expect(await storage(page)).toEqual([JSON.stringify({[key]:'awaiting-wallet'}),'{}'])
  await page.reload()
  await connect(page)
  await page.locator('summary').click()
  await expect(button(page,'Clear hold')).toBeDisabled()
  await page.getByRole('checkbox').check()
  await button(page,'Clear hold').click()
  await page.getByLabel('Employee CSV').setInputFiles(fixture(csv))
  await page.getByLabel('Confidential budget').fill('100')
  await page.evaluate(() => Reflect.set(window,'failure','pending'))
  await approve(page,'Review payroll','Encrypt and create')
  await expect(page.getByText(/Waiting for a receipt/)).toBeVisible()
  expect(await storage(page)).toEqual([JSON.stringify({[key]:hash}),'{}'])
  await page.reload()
  await connect(page)
  await expect(button(page,'Review payroll')).toBeDisabled()
  await button(page,'Check receipt').click()
  await expect(page.getByText(/Previous transaction confirmed/)).toBeVisible()
  expect(await storage(page)).toEqual(['{}','{}'])
})

test('a page restored from the back/forward cache uses the latest pending transaction', async ({page}) => {
  await simulation(page)
  await page.goto('/')
  await page.evaluate(({key,hash}) => sessionStorage.setItem(key, hash), {key,hash})
  await page.goto(batch)
  await connect(page)
  const link = page.getByRole('link',{name:/BscScan/})
  await expect(link).toHaveAttribute('href','https://testnet.bscscan.com/tx/' + hash)
  const next = '0x' + 'b'.repeat(64)
  await page.evaluate(({key,next}) => {
    window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))
    sessionStorage.setItem(key,next)
    window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
  },{key,next})
  await connect(page)
  await expect(link).toHaveAttribute('href','https://testnet.bscscan.com/tx/' + next, {timeout:1000})
  await button(page, 'Check receipt').click()
  await expect(page.getByText(/Previous transaction confirmed/)).toBeVisible()
  expect(await storage(page)).toEqual(['{}','{}'])
})

test('a January receipt does not carry over to a February lookup', async ({page}) => {
  await prepare(page)
  await approve(page,'Review payroll','Encrypt and create')
  await expect(page.getByText(/Receipt confirmed/)).toBeVisible()
  await page.locator('main').getByRole('link',{name:'Payroll history'}).click()
  await page.getByLabel('Payroll month').fill('2027-02')
  await button(page,'Load month').click()
  await expect(page).toHaveURL(/202702$/)
  await expect(page.getByText(/Receipt confirmed/)).toHaveCount(0)
})

test('an expired operator detected before signing offers a fresh grant', async ({page}) => {
  await simulation(page)
  await page.goto(batch+'/202612')
  await connect(page)
  await button(page,'Decrypt payroll').click()
  await approve(page,'Grant access · 10 min','Confirm grant')
  await page.evaluate(()=>Reflect.set(window,'expired',true))
  await approve(page,'Settle payroll','Confirm settlement')
  await expect(button(page,'Grant access · 10 min')).toBeVisible()
  await expect(page.getByText(/Inactive/)).toBeVisible()
})

test('a pending decryption stays exclusive across payroll route changes', async ({page}) => {
  await simulation(page)
  await page.goto(batch+'/202612')
  await connect(page)
  await page.evaluate(()=>Reflect.set(window,'delay',true))
  await button(page,'Decrypt payroll').click()
  await page.waitForFunction(()=>Reflect.get(window,'resume'))
  await page.locator('main').getByRole('link',{name:'Payroll history'}).click()
  await page.getByLabel('Payroll month').fill('2026-12')
  await button(page,'Load month').click()
  await expect(button(page,'Decrypt payroll')).toBeDisabled()
  await page.evaluate(()=>Reflect.get(window,'resume')())
  await expect(button(page,'Decrypt payroll')).toBeEnabled()
  await expect(page.getByText('12.345678')).toHaveCount(0)
})

test('recovering a pending receipt elsewhere does not attribute it to this month', async ({page}) => {
  await simulation(page)
  await page.goto(batch+'/202702')
  await page.evaluate(([key,hash])=>sessionStorage.setItem(key,hash),[key,hash])
  await page.reload()
  await connect(page)
  await button(page,'Check receipt').click()
  await expect(page.getByText(/Previous transaction confirmed/)).toBeVisible()
  await expect(page.getByText(/Decrypt the run to verify/)).toHaveCount(0)
})

test('mobile New total budget inline error focuses input with zero overflow and expired-target operator keeps Revoke accessible', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await simulation(page)
  await page.goto(batch + '/202612')
  await connect(page)
  await button(page, 'Decrypt payroll').click()
  const raiseInput = page.getByLabel('New total budget')
  const alert = page.getByRole('alert')
  // Empty submit triggers inline validation (noValidate), focuses input, and keeps input + alert in viewport
  await button(page, 'Raise budget').click()
  await expect(raiseInput).toBeFocused()
  await expect(raiseInput).toBeInViewport({ ratio: 1 })
  await expect(raiseInput).toHaveAttribute('aria-invalid', 'true')
  await expect(raiseInput).toHaveAccessibleDescription(/amount/i)
  await expect(alert).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  // Clicking Raise budget a second time still returns focus to the invalid input
  await button(page, 'Raise budget').click()
  await expect(raiseInput).toBeFocused()
  await raiseInput.fill('20')
  await expect(raiseInput).not.toHaveAttribute('aria-invalid')

  // Both views identify the receipt separately from the last check, even after the local clock passes its expiry.
  await page.clock.install()
  await approve(page, 'Grant access · 10 min', 'Confirm grant')
  await expect(page.getByText(/Active for the payroll contract at last check\. The last grant receipt seen in this tab listed an expiry of \d{2}:\d{2} UTC\./)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  await button(page, 'Open menu').click()
  await page.getByRole('link', { name: 'Treasury', exact: true }).click()
  await expect(page).toHaveURL('/app/treasury')
  await expect(page.getByText(/Active for VeilPayrollBatch at last check\. The last grant receipt seen in this tab listed an expiry of \d{2}:\d{2} UTC\./)).toBeVisible()

  await page.clock.fastForward(630_000)
  const elapsed = page.getByText(/The last grant receipt seen in this tab listed an expiry of \d{2}:\d{2} UTC\. That time has passed on this device\. The current expiry is unknown\./)
  await expect(elapsed).toHaveRole('status')
  await expect(elapsed).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await expect(button(page, 'Revoke access')).toBeEnabled()
  await expect(button(page, 'Check access')).toBeEnabled()

  // Reverify while on-chain isOperator is still true (block time lagged local clock) -> stays honest with Revoke enabled
  await button(page, 'Check access').click()
  await expect(elapsed).toBeVisible()
  await expect(button(page, 'Revoke access')).toBeEnabled()

  // Reverify once on-chain isOperator becomes false -> transitions cleanly to Inactive
  await page.evaluate(() => Reflect.set(window, 'revokeOnChain', true))
  await button(page, 'Check access').click()
  await expect(page.getByText(/Inactive\. Grant a 10-minute approval/)).toBeVisible()
  await expect(button(page, 'Revoke access')).toHaveCount(0)
})

const meter = (page: Page) => page.getByRole('progressbar', {name:'Paid of total salary'})
async function fillRatio(page: Page) {
  const track = await meter(page).boundingBox()
  const fill = await page.locator('.pay-meter-fill').boundingBox()
  return fill!.width / track!.width
}

test('salary 100, budget 200, paid 100 is 100% paid; masked until decrypt; zero paid stays empty; grant states its scope', async ({page}) => {
  await simulation(page)
  await page.goto(batch + '/new')
  await connect(page)
  await page.getByLabel('Payroll month').fill(month)
  await page.getByLabel('Confidential budget').fill('200')
  await page.getByLabel('Employee CSV').setInputFiles(fixture('name,address,salary\r\nSample,' + roster[0] + ',100'))
  // Review step summary right before confirmation: people, total requested, budget.
  const facts = page.locator('.pay-summary .pay-facts')
  await expect(facts).toContainText('People1')
  await expect(facts).toContainText('Total requested100.00 cUSDCMock')
  await expect(facts).toContainText('Budget200.00 cUSDCMock')
  await expect(page.locator('.pay-steps li.done')).toHaveCount(2)
  await expect(page.getByText('Within budget · 100.00 cUSDCMock headroom')).toBeVisible()
  await button(page,'Review payroll').click()
  await expect(page.getByRole('dialog').locator('.pay-facts')).toContainText('Total requested100.00 cUSDCMock')
  await button(page,'Encrypt and create').click()
  await expect(page).toHaveURL(/payroll\/202701$/)
  // Before decryption every amount uses the same fixed mask, which does not hint at digit count.
  const masks = page.locator('.pay-mask > [aria-hidden="true"]')
  await expect(masks).toHaveCount(7)
  for (const text of await masks.allTextContents()) expect(text).toBe('••••••')
  await expect(page.locator('.pay-hero')).not.toContainText(/\d/)
  await expect(page.locator('.pay-ledger')).not.toContainText(/\d\.\d/)
  await expect(meter(page)).toHaveCount(0)
  await expect(page.getByText('Draft', {exact:true})).toBeVisible()
  await button(page,'Decrypt payroll').click()
  // Zero paid never fills the bar.
  await expect(meter(page)).toHaveAttribute('aria-valuenow', '0')
  expect(await fillRatio(page)).toBe(0)
  await expect(page.getByText('Unpaid', {exact:true})).toBeVisible()
  await expect(page.getByText('Within budget · 100.00 cUSDCMock headroom')).toBeVisible()
  // Grant modal: token, contract, 10 minutes, every period, no amount cap.
  await button(page,'Grant access · 10 min').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('TokencUSDCMock')
  await expect(dialog).toContainText(deployment.token)
  await expect(dialog).toContainText('Payroll batch contract')
  await expect(dialog).toContainText(deployment.address)
  await expect(dialog).toContainText('Up to 10 minutes')
  await expect(dialog).toContainText('Every payroll period')
  await expect(dialog).toContainText('Amount capNone')
  await expect(dialog).toContainText('No amount cap')
  await expect(dialog).toContainText('any amount of this wallet’s cUSDCMock')
  await expect(dialog).not.toContainText(/\d{2}:\d{2} UTC/)
  await button(page,'Confirm grant').click()
  await expect(dialog).not.toBeVisible()
  await approve(page,'Settle payroll','Confirm settlement')
  // The receipt alone never claims an amount.
  const banner = page.locator('.pay-verified[role="status"]')
  await expect(banner).toContainText('Receipt confirmed.')
  await expect(banner).toContainText('Decrypt the run to verify')
  await expect(banner).not.toContainText('100.00')
  await button(page,'Decrypt payroll').click()
  await expect(banner).toContainText('Cumulative payroll at block 148940600: 100.00 of 100.00 cUSDCMock paid, 0.00 outstanding.')
  await expect(banner).not.toContainText('Decrypt the run to verify')
  await expect(meter(page)).toHaveAttribute('aria-valuenow', '100')
  await expect(meter(page)).toHaveAttribute('aria-valuetext', '100% paid')
  expect(await fillRatio(page)).toBeCloseTo(1, 2)
  await expect(page.getByText('100% paid', {exact:true})).toBeVisible()
  await expect(page.getByText('Paid in full', {exact:true})).toBeVisible()
  await expect(page.getByText('Within budget · 100.00 cUSDCMock headroom')).toBeVisible()
  await expect(button(page,'Retry settlement')).toHaveCount(0)
  await expect(button(page,'Raise budget')).toHaveCount(0)
  await expect(button(page,'Revoke access')).toBeEnabled()
  await expect(button(page,'Check access')).toBeEnabled()
  // Hiding amounts also removes them from the receipt line.
  await button(page,'Hide amounts').click()
  await expect(banner).toContainText('Decrypt the run to verify')
  await expect(page.getByText('100.00 of 100.00')).toHaveCount(0)
  expect(await storage(page)).toEqual(['{}','{}'])
})

test('settling 2 of 3 at 390 shows selection, total, order and a visible roster-lock warning, then retry and revoke', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844})
  await prepare(page)
  await page.getByLabel('Confidential budget').fill('100')
  // The same abbreviation must not make two recipients indistinguishable on touch devices.
  const similar = '0x1111' + '2'.repeat(32) + '1111'
  await page.getByLabel('Employee CSV').setInputFiles(fixture(csv.replace(roster[1], similar)))
  await expect(page.getByLabel('Recipient address').nth(1)).toHaveValue(similar)
  const visibleAddresses = async (selector: string, values: string[]) => {
    const addresses = page.locator(selector + ' .addr-full')
    await expect(addresses).toHaveText(values)
    for (const addr of await addresses.all()) {
      await expect(addr).toHaveCSS('clip', 'auto')
      expect(await addr.evaluate(node => node.getBoundingClientRect().width)).toBeGreaterThan(44)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  }
  const recipients = [roster[0], similar, roster[2]]
  await button(page,'Review payroll').click()
  await visibleAddresses('.pay-transfers', recipients)
  await button(page,'Encrypt and create').click()
  await button(page,'Decrypt payroll').click()
  await visibleAddresses('.pay-payment', recipients)
  for (const width of [768, 1024]) {
    await page.setViewportSize({ width, height: 844 })
    const headings = await page.locator('.pay-ledger-head span').evaluateAll(nodes =>
      nodes.map(node => { const { top, right } = node.getBoundingClientRect(); return { top, right } }))
    const figures = await page.locator('.pay-figures').first().locator(':scope > div').evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().right))
    expect(headings).toHaveLength(4)
    headings.slice(1).forEach(({ top, right }, index) => {
      expect(top).toBe(headings[0].top)
      expect(Math.abs(right - figures[index])).toBeLessThan(1)
    })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.pay-payment').first().locator('.pay-figures')).toHaveCSS('text-align', 'right')
  await button(page,'Grant access · 10 min').click()
  await visibleAddresses('.pay-dialog .pay-facts', [deployment.token])
  await button(page,'Confirm grant').click()
  await page.getByLabel('Select ' + roster[2]).uncheck()
  await expect(page.getByText('2 of 3 selected · 75.00 cUSDCMock')).toBeVisible()
  await button(page,'Settle payroll').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('.pay-facts')).toContainText('Recipients2 of 3 selected')
  await expect(dialog.locator('.pay-facts')).toContainText('Total requested75.00 cUSDCMock')
  const order = dialog.locator('.pay-transfers li')
  await expect(order).toHaveCount(2)
  await expect(order.nth(0)).toContainText(roster[0])
  await expect(order.nth(0)).toContainText('40.00')
  await visibleAddresses('.pay-transfers', [roster[0], similar])
  const warning = dialog.locator('.pay-lock-warning')
  await expect(warning).toContainText('locks the whole roster')
  await expect(warning).toContainText('including 1 not selected, even if a transfer moves 0 tokens')
  await expect(warning).toBeInViewport({ratio: 1})
  await button(page,'Confirm settlement').click()
  await expect(dialog).not.toBeVisible()
  await button(page,'Decrypt payroll').click()
  await expect(page.getByText('75% paid', {exact:true})).toBeVisible()
  await expect(page.getByText('Partially paid', {exact:true})).toBeVisible()
  expect(await fillRatio(page)).toBeCloseTo(0.75, 2)
  await expect(page.getByRole('checkbox')).toHaveCount(1)
  await button(page,'Retry settlement').click()
  await expect(dialog.locator('.pay-facts')).toContainText('Recipients1 of 3 selected')
  await expect(dialog.locator('.pay-facts')).toContainText('Total requested25.00 cUSDCMock')
  await expect(dialog.locator('.pay-lock-warning')).toHaveCount(0)
  await expect(dialog).toContainText('already locked')
  await button(page,'Confirm settlement').click()
  await button(page,'Decrypt payroll').click()
  await expect(page.getByText('100% paid', {exact:true})).toBeVisible()
  await expect(page.getByText('Paid in full', {exact:true})).toBeVisible()
  await approve(page,'Revoke access','Confirm revoke')
  await expect(page.getByText(/Inactive/)).toBeVisible()
  expect(await page.evaluate(() => Reflect.get(window, 'submitted'))).toEqual(['create','grant','settle','settle','revoke'])
  expect(await storage(page)).toEqual(['{}','{}'])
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
  test('focus after create, grant, settle, Decrypt, Reload and Escape never falls to the page or the skip link at ' + width, async ({page}) => {
    await page.setViewportSize({width, height: 844})
    await simulation(page)
    await page.goto(batch + '/new')
    await connect(page)
    await page.getByLabel('Payroll month').fill(month)
    await page.getByLabel('Confidential budget').fill('200')
    await page.getByLabel('Employee CSV').setInputFiles(fixture('name,address,salary\r\nSample,' + roster[0] + ',100'))
    await approve(page, 'Review payroll', 'Encrypt and create')
    await expect(page).toHaveURL(/payroll\/202701$/)
    await expect(page.locator('.pay-verified[role="status"]')).toContainText('Receipt confirmed.')
    await focusKept(page, '.pay-status')
    // Decrypt swaps the button for the amounts: focus rests on the result panel.
    await button(page, 'Decrypt payroll').click()
    await expect(page.getByText('Unpaid', {exact:true})).toBeVisible()
    await focusKept(page, '.pay-hero')
    await approve(page, 'Grant access · 10 min', 'Confirm grant')
    await expect(page.locator('.pay-verified[role="status"]')).toContainText('Operator access is checked again below.')
    await focusKept(page, '.pay-status')
    await button(page, 'Settle payroll').click()
    // The employer wallet address in the 390 px dialog wraps into even halves, never a short tail.
    const address = page.getByRole('dialog').locator('code.pay-dialog-address').last()
    await expect(address).toHaveText('0x' + '9'.repeat(40))
    const lines = await address.evaluate(node => {
      const text = node.firstChild!
      const range = document.createRange()
      const rows = new Map<number, number>()
      for (let i = 0; i < text.textContent!.length; i++) {
        range.setStart(text, i)
        range.setEnd(text, i + 1)
        const top = Math.round(range.getBoundingClientRect().top)
        rows.set(top, (rows.get(top) ?? 0) + 1)
      }
      return [...rows.values()]
    })
    expect(Math.max(...lines) - Math.min(...lines)).toBeLessThanOrEqual(1)
    await button(page, 'Confirm settlement').click()
    await expect(page.getByRole('dialog')).not.toBeVisible()
    await expect(page.locator('.pay-verified[role="status"]')).toContainText('Decrypt the run to verify')
    await focusKept(page, '.pay-status')
    await button(page, 'Decrypt payroll').click()
    await expect(page.getByText('Paid in full', {exact:true})).toBeVisible()
    await focusKept(page, '.pay-hero')
    // Reload remounts the month: focus stays in the page view.
    await button(page, 'Reload month').click()
    await expect(button(page, 'Decrypt payroll')).toBeVisible()
    await focusKept(page, '.pay-view')
    // Escape keeps the native focus return to an opener that still exists.
    await button(page, 'Revoke access').click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).not.toBeVisible()
    await expect(button(page, 'Revoke access')).toBeFocused()
    await button(page, 'Revoke access').click()
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(button(page, 'Revoke access')).toBeFocused()
    await expect(page.locator('.skip-link')).not.toBeInViewport()
    expect(await page.evaluate(() => Reflect.get(window, 'submitted'))).toEqual(['create','grant','settle'])
  })
}

// Phase E: CSV guidance sits beside Import CSV, says a valid file replaces the list, and each person is one group on mobile.
for (const width of [390, 1440]) {
  test('CSV guidance is next to Import and people are grouped at ' + width, async ({page}) => {
    await page.setViewportSize({width, height: 900})
    await simulation(page)
    await page.goto('/app/employees')
    await connect(page)
    await expect(page.getByRole('region', { name: 'Roster summary' })).toBeVisible()
    const csvPanel = page.getByRole('group', {name: 'Import from CSV'})
    await expect(csvPanel).toContainText('A valid file replaces the whole list below.')
    await expect(csvPanel).toContainText('A file with errors changes nothing.')
    await expect(csvPanel).toContainText('placeholder address')
    const importer = csvPanel.getByRole('button', {name: 'Import CSV', exact: true})
    await expect(importer).toBeVisible()
    await expect(csvPanel.getByRole('link', {name: 'CSV template'})).toBeVisible()
    await expect(csvPanel).toHaveAccessibleDescription(/A valid file replaces the whole list below/)
    const guide = await csvPanel.locator('#pay-csv-help').boundingBox()
    const button = await importer.boundingBox()
    // Adjacent: the guidance and the button share one panel, within 200px of each other.
    expect(Math.abs(button!.y - (guide!.y + guide!.height))).toBeLessThan(200)
    await page.getByLabel('Employee CSV').setInputFiles(fixture(csv))
    await expect(page.getByLabel('Recipient address')).toHaveCount(3)
    // The error appears inside the same panel, next to Import CSV.
    await page.getByLabel('Employee CSV').setInputFiles(fixture(csv.replace(roster[1], roster[0])))
    await expect(csvPanel.getByRole('alert')).toContainText('Row 3')
    await expect(page.getByLabel('Recipient address').nth(1)).toHaveValue(roster[1])
    let previousBottom = 0
    for (const index of [0, 1, 2]) {
      const person = page.getByRole('group', {name: 'Employee ' + (index + 1), exact: true})
      const box = (await person.boundingBox())!
      for (const label of ['Name (optional)', 'Recipient address', 'Salary · cUSDCMock']) {
        const field = (await person.getByLabel(label, {exact: true}).boundingBox())!
        expect(field.y).toBeGreaterThanOrEqual(box.y)
        expect(field.y + field.height).toBeLessThanOrEqual(box.y + box.height + 1)
      }
      await expect(person.locator('.pay-row-num')).toHaveText(String(index + 1))
      if (width < 690) {
        // Mobile: one card per person, its index and legend visible above the fields, cards stacked without overlap.
        await expect(person.locator('legend')).toBeVisible()
        await expect(person.locator('.pay-row-num')).toBeVisible()
        expect(await person.evaluate(el => getComputedStyle(el).borderTopStyle)).toBe('solid')
        expect(box.y).toBeGreaterThanOrEqual(previousBottom)
        const name = (await person.getByLabel('Name (optional)', {exact: true}).boundingBox())!
        const address = (await person.getByLabel('Recipient address', {exact: true}).boundingBox())!
        const salary = (await person.getByLabel('Salary · cUSDCMock', {exact: true}).boundingBox())!
        expect(name.y).toBeLessThan(address.y)
        expect(address.y).toBeLessThan(salary.y)
      }
      previousBottom = box.y + box.height
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await storage(page)).toEqual(['{}','{}'])
  })
}

test('history rows separate created, locked and unverified and never infer payment from events', async ({page}) => {
  await simulation(page)
  await page.addInitScript(() => Reflect.set(window, 'manyRuns', true))
  await page.goto(batch)
  await connect(page)
  const rows = page.locator('.pay-run-row')
  await expect(rows).toHaveCount(3)
  const row = (month: string) => rows.filter({hasText: month})
  await expect(row('December 2026')).toContainText('Created · draft')
  await expect(row('January 2027')).toContainText('Locked')
  await expect(row('February 2027')).toContainText('Unverified')
  for (const [month, period, tx] of [['December 2026', 202612, hash], ['January 2027', 202701, '0x' + 'b'.repeat(64)]] as const) {
    await expect(row(month)).toContainText('Employer · this wallet')
    await expect(row(month).getByRole('link', {name: 'Open ' + month})).toHaveAttribute('href', '/app/payroll/' + period)
    await expect(row(month).getByRole('link', {name: /Created at block/})).toHaveAttribute('href', 'https://testnet.bscscan.com/tx/' + tx)
  }
  await expect(page.locator('.pay-runs')).not.toContainText(/paid in full|partially paid|unpaid/i)
  await expect(page.locator('.pay-run-legend')).toContainText('decrypt the month to see what was paid')
  // Period search comes first, above the rows.
  const top = (locator: ReturnType<Page['locator']>) => locator.evaluate(node => node.getBoundingClientRect().top)
  expect(await top(page.getByLabel('Payroll month'))).toBeLessThan(await top(rows.first()))
  await expect(button(page, 'Older blocks')).toBeVisible()
  await page.evaluate(() => Reflect.set(window, 'pauseStatus', true))
  await button(page, 'Latest blocks').click()
  await page.waitForFunction(() => Boolean(Reflect.get(window, 'finishStatus')))
  await expect(row('December 2026')).toContainText('Checking state')
  await page.evaluate(() => Reflect.get(window, 'finishStatus')())
  await expect(row('December 2026')).toContainText('Locked')
  await row('January 2027').getByRole('link', {name: 'Open January 2027'}).click()
  await expect(page).toHaveURL(/\/app\/payroll\/202701$/)
  await expect(page.getByRole('heading', {name: 'Roster locked'})).toBeVisible()
})

// Handoff 4 item 2: a 42-character recipient address must be readable in full on small screens, after CSV import and while typing.
const twinA = '0x1234' + '0'.repeat(16) + 'a'.repeat(16) + 'abcd'
const twinB = '0x1234' + '0'.repeat(16) + 'b'.repeat(16) + 'abcd'
const twins = 'name,address,salary\r\nTwin A,' + twinA + ',40\r\nTwin B,' + twinB + ',35\r\nSample 2,' + roster[2] + ',25'
const overflow = (page: Page) => page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth])

for (const width of [375, 390]) {
  test('recipient addresses with the same prefix and suffix are readable in full at ' + width, async ({page}) => {
    await page.setViewportSize({width, height: 844})
    await simulation(page)
    await page.goto(batch + '/new')
    await connect(page)
    await page.getByLabel('Employee CSV').setInputFiles(fixture(twins))
    const values = [twinA, twinB, roster[2]]
    const echoes = page.locator('.pay-address-full')
    await expect(echoes).toHaveCount(3)
    const measured: string[] = []
    for (const [index, address] of values.entries()) {
      const person = page.getByRole('group', {name: 'Employee ' + (index + 1), exact: true})
      const input = person.getByLabel('Recipient address', {exact: true})
      // The field keeps its value; the input itself is too narrow for 42 characters, so the echo is needed.
      await expect(input).toHaveValue(address)
      const fit = await input.evaluate((el: HTMLInputElement) => ({ client: el.clientWidth, scroll: el.scrollWidth }))
      expect(fit.scroll).toBeGreaterThan(fit.client)
      const echo = person.locator('.pay-address-full')
      await expect(echo).toBeVisible()
      await expect(echo).toHaveText(address)
      await expect(echo).toHaveAttribute('aria-hidden', 'true')
      await expect(echo).toHaveCSS('font-family', /Mono/)
      const box = await echo.evaluate(el => {
        const r = el.getBoundingClientRect()
        const lines = new Set(Array.from(el.getClientRects(), rect => Math.round(rect.top))).size
        return { left: r.left, right: r.right, scroll: el.scrollWidth, client: el.clientWidth, lines, height: r.height }
      })
      // Fully inside the viewport and not clipped; wraps into at most two even lines.
      expect(box.left).toBeGreaterThanOrEqual(0)
      expect(box.right).toBeLessThanOrEqual(width)
      expect(box.scroll).toBeLessThanOrEqual(box.client)
      expect(box.height).toBeLessThan(60)
      // The accessible name stays the label; the echo is not read a second time.
      await expect(input).toHaveAccessibleName('Recipient address')
      await expect(person.getByText(address, {exact: true})).toHaveAttribute('aria-hidden', 'true')
      measured.push(`${index + 1}: input ${fit.client}/${fit.scroll}px, echo ${Math.round(box.right - box.left)}px`)
    }
    // Same prefix and suffix, different middle: both echoes show different full strings.
    expect(await echoes.nth(0).textContent()).not.toBe(await echoes.nth(1).textContent())
    const [scroll, client] = await overflow(page)
    expect(scroll).toBeLessThanOrEqual(client)
    console.log(`address echo at ${width}: innerWidth ${await page.evaluate(() => innerWidth)}, scrollWidth ${scroll}, clientWidth ${client}; ` + measured.join('; '))
    // Typing updates the echo live; a short value that fits shows none; focus order is unchanged.
    const first = page.getByLabel('Recipient address').first()
    await first.fill('')
    await expect(echoes).toHaveCount(2)
    await first.pressSequentially(twinB.slice(0, 20))
    await first.pressSequentially(twinB.slice(20))
    await expect(echoes.first()).toHaveText(twinB)
    await expect(first).toBeFocused()
    await page.getByLabel('Name (optional)').first().focus()
    await page.keyboard.press('Tab')
    await expect(first).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByLabel('Salary · cUSDCMock').first()).toBeFocused()
    // Duplicate error is still described on the field, with the full address still visible.
    await page.getByLabel('Payroll month').fill(month)
    await page.getByLabel('Confidential budget').fill('100')
    await button(page, 'Review payroll').click()
    await expect(page.getByLabel('Recipient address').nth(1)).toBeFocused()
    await expect(page.getByLabel('Recipient address').nth(1)).toHaveAccessibleDescription(/Row 2 .*already appears/)
    await expect(echoes.nth(1)).toHaveText(twinB)
    await first.fill(twinA)
    await expect(echoes.first()).toHaveText(twinA)
    await button(page, 'Review payroll').click()
    const dialog = page.getByRole('dialog')
    // Review shows each full address in checksum case.
    await expect(dialog.locator('.pay-transfers .addr-full')).toHaveText(values.map(value => new RegExp('^' + value + '$', 'i')))
    await page.keyboard.press('Escape')
    const [after, afterClient] = await overflow(page)
    expect(after).toBeLessThanOrEqual(afterClient)
    expect(await storage(page)).toEqual(['{}','{}'])
  })
}

test('the address echo also works on Employees at 390 and stays off where the field fits', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844})
  await simulation(page)
  await page.goto('/app/employees')
  await connect(page)
  await page.getByLabel('Employee CSV').setInputFiles(fixture(twins))
  await expect(page.locator('.pay-address-full')).toHaveText([twinA, twinB, roster[2]])
  const [scroll, client] = await overflow(page)
  expect(scroll).toBeLessThanOrEqual(client)
  for (const width of [768, 1440]) {
    await page.setViewportSize({width, height: 900})
    await expect(page.locator('.pay-address-full')).toHaveCount(0)
    for (const input of await page.getByLabel('Recipient address').all()) {
      expect(await input.evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
  }
  await page.setViewportSize({width: 390, height: 844})
  await expect(page.locator('.pay-address-full')).toHaveCount(3)
  expect(await storage(page)).toEqual(['{}','{}'])
})
