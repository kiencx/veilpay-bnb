import { expect, test } from '@playwright/test'

for (const width of [390, 768, 1440]) {
  test('public lab at ' + width, async ({ page }) => {
    await page.setViewportSize({width,height:850})
    await page.goto('/playground')
    await expect(page.getByRole('button',{name:'Encrypt and send'})).toBeDisabled()
    await expect(page.locator('#tx')).toBeEnabled()
    await page.locator('#tx').fill('invalid')
    await page.getByRole('button',{name:'Load',exact:true}).click()
    await expect(page.getByText(/Paste a full transaction hash/)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.getByRole('link',{name:/Get test tokens/}).click()
    await expect(page.locator('#wrap')).toBeDisabled()
    await expect(page.getByRole('link',{name:/Transfer lab/})).toHaveAttribute('href','/playground#lab')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.getByRole('link', { name: /Transfer lab/ }).click()
    await expect(page.locator('#lab')).toBeFocused()
  })
}

test('reload recovers only the pending public hash and asks to reconcile', async ({page}) => {
  const hash = '0x' + 'ab'.repeat(32)
  await page.goto('/playground')
  await page.evaluate(value => sessionStorage.setItem('veilpay.97.pending',value),hash)
  await page.reload()
  await expect(page.locator('#tx')).toHaveValue(hash)
  await expect(page.getByText(/Review the previous transfer/)).toBeVisible()
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 850 })
    expect(await page.locator('.recovery a').evaluate(link => link.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  await expect(page.locator('#amount')).toHaveValue('')
  await page.getByRole('button',{name:'I checked the receipt'}).click()
  await page.reload()
  await expect(page.locator('#tx')).toHaveValue('')
})

test('an interrupted wallet prompt survives refresh without a hash', async ({page}) => {
  await page.goto('/playground')
  await page.evaluate(() => sessionStorage.setItem('veilpay.97.pending','awaiting-wallet'))
  await page.reload()
  await expect(page.getByText(/Check your wallet history/)).toBeVisible()
  await expect(page.locator('#tx')).toHaveValue('')
})

test('bfcache restore refreshes pending direct transfer hash and refuses to clear a newer hash', async ({ page }) => {
  const oldHash = '0x' + 'aa'.repeat(32)
  const newHash = '0x' + 'bb'.repeat(32)
  await page.goto('/playground')
  await page.evaluate(value => sessionStorage.setItem('veilpay.97.pending', value), oldHash)
  await page.reload()
  await expect(page.locator('#tx')).toHaveValue(oldHash)
  // Another navigation updated sessionStorage before clicking "I checked the receipt"
  await page.evaluate(value => sessionStorage.setItem('veilpay.97.pending', value), newHash)
  await page.getByRole('button', { name: 'I checked the receipt' }).click()
  await expect(page.locator('#tx')).toHaveValue(newHash)
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.pending'))).toBe(newHash)
  // pageshow persisted also syncs UI directly
  const thirdHash = '0x' + 'cc'.repeat(32)
  await page.evaluate(value => {
    sessionStorage.setItem('veilpay.97.pending', value)
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  }, thirdHash)
  await expect(page.locator('#tx')).toHaveValue(thirdHash)
})

test('superseded direct transfer prompt after accountsChanged or pagehide cannot deadlock recovery or corrupt newer hold', async ({ page }) => {
  const newerHash = '0x' + 'dd'.repeat(32)
  const staleHash = '0x' + 'ee'.repeat(32)
  const sender = '0x1111111111111111111111111111111111111111'
  const recipient = '0x2222222222222222222222222222222222222222'
  await page.addInitScript(sender => {
    const events = new Map<string, () => void>()
    Object.assign(window, {
      sendPrompts: [],
      ethereum: {
        on: (event: string, fn: () => void) => events.set(event, fn),
        removeListener: (event: string) => events.delete(event),
        request: async ({ method }: { method: string }) => {
          if (method === 'eth_chainId') return '0x61'
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [sender]
          throw Error('Unexpected wallet request ' + method)
        },
      },
    })
    for (const name of ['accountsChanged', 'chainChanged', 'disconnect']) {
      window.addEventListener(name, () => events.get(name)?.())
    }
  }, sender)
  await page.route('**/assets/zama-*.js', route => {
    const real = JSON.stringify(route.request().url() + '?original')
    return route.fulfill({
      contentType: 'text/javascript',
      body: `
        import * as original from ${real}
        export * from ${real}
        export function createSession(ethereum, account) {
          const base = original.createSession(ethereum, account)
          return {
            ...base,
            async send(_to, _value, onEncrypted) {
              onEncrypted()
              return new Promise((resolve, reject) => { window.sendPrompts.push({ resolve, reject }) })
            },
          }
        }`,
    })
  })
  await page.goto('/playground')

  // 1. accountsChanged during in-flight send must immediately unlock "I checked the receipt" without reload
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.locator('#recipient').fill(recipient)
  await page.locator('#amount').fill('1')
  await page.getByRole('button', { name: 'Encrypt and send' }).click()
  await page.waitForFunction(() => (Reflect.get(window, 'sendPrompts') as unknown[]).length === 1)
  await page.evaluate(() => window.dispatchEvent(new Event('accountsChanged')))
  await expect(page.getByRole('button', { name: 'I checked the receipt' })).toBeEnabled()

  // Clear recovery, start prompt #2 (awaiting-wallet), and settle superseded prompt #1 -> must not erase prompt #2's hold
  await page.getByRole('button', { name: 'I checked the receipt' }).click()
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.locator('#recipient').fill(recipient)
  await page.locator('#amount').fill('1')
  await page.getByRole('button', { name: 'Encrypt and send' }).click()
  await page.waitForFunction(() => (Reflect.get(window, 'sendPrompts') as unknown[]).length === 2)
  await page.evaluate(async () => {
    (Reflect.get(window, 'sendPrompts') as { reject: (e: unknown) => void }[])[0].reject({ code: 4001 })
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.pending'))).toBe('awaiting-wallet')
  await expect(page.getByRole('button', { name: 'I checked the receipt' })).toBeDisabled()

  // 2. pagehide/pageshow with newer awaiting-wallet: late 4001 rejection of prompt #2 must not erase hold
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    sessionStorage.setItem('veilpay.97.pending', 'awaiting-wallet')
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await expect(page.getByRole('button', { name: 'I checked the receipt' })).toBeEnabled()
  await page.evaluate(async () => {
    (Reflect.get(window, 'sendPrompts') as { reject: (e: unknown) => void }[])[1].reject({ code: 4001 })
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.pending'))).toBe('awaiting-wallet')

  // 3. Late resolution of prompt #3 after pagehide must not overwrite awaiting-wallet or wipe user-entered #tx
  await page.getByRole('button', { name: 'I checked the receipt' }).click()
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.locator('#recipient').fill(recipient)
  await page.locator('#amount').fill('1')
  await page.getByRole('button', { name: 'Encrypt and send' }).click()
  await page.waitForFunction(() => (Reflect.get(window, 'sendPrompts') as unknown[]).length === 3)
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }))
    sessionStorage.setItem('veilpay.97.pending', 'awaiting-wallet')
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await page.locator('#tx').fill(newerHash)
  await page.evaluate(async h => {
    (Reflect.get(window, 'sendPrompts') as { resolve: (v: string) => void }[])[2].resolve(h)
    await Promise.resolve()
    await Promise.resolve()
  }, staleHash)
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.pending'))).toBe('awaiting-wallet')
  await expect(page.locator('#tx')).toHaveValue(newerHash)

  // 4. Storage cleared mid-prompt still records real broadcast hash; storage errors fail closed on reconciliation & pageshow
  const broadcastHash = '0x' + 'ff'.repeat(32)
  await page.route('https://bsc-testnet.bnbchain.org/**', async route => {
    const body = route.request().postDataJSON() as { id: number, method: string }
    if (body.method === 'eth_getTransactionReceipt') {
      return route.fulfill({
        json: { jsonrpc: '2.0', id: body.id, result: { transactionHash: broadcastHash, blockNumber: null, status: '0x1', logs: [] } },
      })
    }
    return route.fulfill({ json: { jsonrpc: '2.0', id: body.id, error: { code: -32000, message: 'mocked' } } })
  })
  await page.getByRole('button', { name: 'I checked the receipt' }).click()
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.locator('#recipient').fill(recipient)
  await page.locator('#amount').fill('1')
  await page.getByRole('button', { name: 'Encrypt and send' }).click()
  await page.waitForFunction(() => (Reflect.get(window, 'sendPrompts') as unknown[]).length === 4)
  await page.evaluate(h => {
    sessionStorage.removeItem('veilpay.97.pending')
    ;(Reflect.get(window, 'sendPrompts') as { resolve: (v: string) => void }[])[3].resolve(h)
  }, broadcastHash)
  await expect(page.locator('.recovery a')).toContainText(broadcastHash)
  await expect(page.getByRole('button', { name: 'I checked the receipt' })).toBeEnabled()
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.pending'))).toBe(broadcastHash)
  await page.evaluate(() => {
    Object.defineProperty(Storage.prototype, 'getItem', {
      configurable: true,
      value: () => { throw new DOMException('Blocked', 'SecurityError') },
    })
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
  })
  await expect(page.locator('.recovery a')).toContainText(broadcastHash)
  await expect(page.getByRole('alert')).toContainText('Enable session storage to continue.')
  await page.getByRole('button', { name: 'I checked the receipt' }).click()
  await expect(page.locator('.recovery a')).toContainText(broadcastHash)
  await expect(page.getByRole('button', { name: 'Encrypt and send' })).toBeDisabled()
})

test('restored transaction field drops a previously loaded receipt', async ({page}) => {
  const hash = '0x'+'aa'.repeat(32)
  const next = '0x'+'bb'.repeat(32)
  const {toEventSelector} = await import('viem')
  await page.route('https://bsc-testnet.bnbchain.org/**', route => {
    const {id,method} = route.request().postDataJSON()
    const result = method === 'eth_chainId' ? '0x61' : {
      transactionHash:hash, blockNumber:'0xa', status:'0x1',
      logs:[{address:'0xbD875FBC6048461f703691793049Da082CeF9e78', data:'0x',
        topics:[toEventSelector('ConfidentialTransfer(address,address,bytes32)'), ...['1','2'].map(n=>'0x'+n.repeat(40).padStart(64,'0')), next]}]
    }
    return route.fulfill({json:{id,jsonrpc:'2.0',result}})
  })
  await page.goto('/playground')
  await page.locator('#tx').fill(hash)
  await page.getByRole('button',{name:'Load',exact:true}).click()
  await expect(page.getByText('Block 10',{exact:true})).toBeVisible()
  await page.evaluate(value=>{
    sessionStorage.setItem('veilpay.97.pending',value)
    window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))
  },next)
  await expect(page.locator('#tx')).toHaveValue(next)
  await expect(page.getByText('Block 10',{exact:true})).toHaveCount(0)
})

test('direct transfer shows in-panel receipt confirmation separated from private amount verification and clears on reconcile or wallet change', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const sender = '0x1111111111111111111111111111111111111111'
  const recipient = '0x2222222222222222222222222222222222222222'
  const txHash = '0x' + '55'.repeat(32)
  const handle = '0x' + '66'.repeat(32)
  const { toEventSelector, pad } = await import('viem')
  await page.addInitScript(sender => {
    const events = new Map<string, () => void>()
    Object.assign(window, {
      ethereum: {
        on: (event: string, fn: () => void) => events.set(event, fn),
        removeListener: (event: string) => events.delete(event),
        request: async ({ method }: { method: string }) => {
          if (method === 'eth_chainId') return '0x61'
          if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [sender]
          throw Error('Unexpected wallet request ' + method)
        },
      },
    })
    for (const name of ['accountsChanged', 'chainChanged', 'disconnect']) {
      window.addEventListener(name, () => events.get(name)?.())
    }
  }, sender)
  await page.route('**/assets/zama-*.js', route => {
    const real = JSON.stringify(route.request().url() + '?original')
    return route.fulfill({
      contentType: 'text/javascript',
      body: `
        import * as original from ${real}
        export * from ${real}
        export function createSession(ethereum, account) {
          const base = original.createSession(ethereum, account)
          return {
            ...base,
            async decrypt() { return 1000000n },
            async send(_to, _value, onEncrypted) {
              onEncrypted()
              return '${txHash}'
            },
          }
        }`,
    })
  })
  await page.route('https://bsc-testnet.bnbchain.org/**', route => {
    const { id, method } = route.request().postDataJSON()
    if (method === 'eth_chainId') return route.fulfill({ json: { id, jsonrpc: '2.0', result: '0x61' } })
    if (method === 'eth_blockNumber') return route.fulfill({ json: { id, jsonrpc: '2.0', result: '0x2a' } })
    if (method === 'eth_getTransactionReceipt') {
      return route.fulfill({
        json: {
          id, jsonrpc: '2.0',
          result: {
            transactionHash: txHash, blockNumber: '0x2a', status: '0x1',
            logs: [{
              address: '0xbD875FBC6048461f703691793049Da082CeF9e78', data: '0x',
              topics: [toEventSelector('ConfidentialTransfer(address,address,bytes32)'), pad(sender), pad(recipient), handle],
            }],
          },
        },
      })
    }
    return route.fulfill({ json: { id, jsonrpc: '2.0', result: null } })
  })

  await page.goto('/playground')
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.locator('#recipient').fill(recipient)
  await page.locator('#amount').fill('1')
  await page.getByRole('button', { name: 'Encrypt and send' }).click()

  const sendPanel = page.locator('.panels section').first()
  const receiptNotice = sendPanel.locator('.send-receipt')
  await expect(receiptNotice).toBeVisible()
  await expect(receiptNotice).toContainText('Receipt confirmed · Block 42.')
  await expect(receiptNotice).toContainText('a confirmed receipt can still mean zero tokens moved')
  await expect(receiptNotice.getByRole('link', { name: 'Inspect a receipt' })).toHaveAttribute('href', '#inspect-receipt')
  const inspect = page.locator('#inspect-receipt')
  await inspect.getByRole('button', { name: 'Decrypt actual amount' }).click()
  const hide = inspect.getByRole('button', { name: 'Hide', exact: true })
  expect(await hide.evaluate(button => button.getBoundingClientRect().width)).toBeGreaterThanOrEqual(44)
  await hide.click()
  await expect(inspect.getByText(/Transferred /)).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  // Reconciling clears the in-panel send confirmation
  await page.getByRole('button', { name: 'I checked the receipt' }).click()
  await expect(receiptNotice).toHaveCount(0)

  // Sending again and disconnecting / accountsChanged also clears the confirmation
  await page.locator('#recipient').fill(recipient)
  await page.locator('#amount').fill('0.50')
  await page.getByRole('button', { name: 'Encrypt and send' }).click()
  await expect(receiptNotice).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('accountsChanged')))
  await expect(receiptNotice).toHaveCount(0)
})

test('direct transfer handles rejected connect, wrong chain switch/addChain, locked wallet, and real 4001 tx rejection before broadcast (TC02-03, TC02-05, TC02-06, TC12-05)', async ({ page }) => {
  const sender = '0x1111111111111111111111111111111111111111'
  const recipient = '0x2222222222222222222222222222222222222222'
  const token = '0xbD875FBC6048461f703691793049Da082CeF9e78'
  const roster = [
    '0x9829C37967C42DFdC022402d889B2bdAFA099dfF',
    '0xC94300182710525711C4826C444f73B0D196BB6A',
    '0xf365AAD85002dC128F464E39F960325d9dE8B54C',
  ] as const
  const { encodeAbiParameters, numberToHex, toFunctionSelector } = await import('viem')
  const word = (n: number) => numberToHex(n, { size: 32 })

  await page.route('https://bsc-testnet.bnbchain.org/**', async route => {
    const { id, method, params } = route.request().postDataJSON()
    let result: unknown
    if (method === 'eth_chainId') result = '0x61'
    else if (method === 'eth_blockNumber') result = numberToHex(148939000)
    else if (method === 'eth_call') {
      const data: string = params[0].data
      if (data.startsWith(toFunctionSelector('getRun(address,uint32)'))) {
        result = encodeAbiParameters([{ type: 'address[]' }, { type: 'bool' }], [roster, true])
      } else if (data.startsWith(toFunctionSelector('getEntry(address,uint32,address)'))) {
        const idx = roster.findIndex(r => data.toLowerCase().endsWith(r.slice(2).toLowerCase()))
        result = encodeAbiParameters([{ type: 'bytes32' }, { type: 'bytes32' }], [word(21 + idx * 2), word(22 + idx * 2)])
      } else {
        result = encodeAbiParameters(Array(4).fill({ type: 'bytes32' }), [word(11), word(12), word(13), word(14)])
      }
    } else throw Error('Unexpected public RPC in lab test: ' + method)
    await route.fulfill({ json: { id, jsonrpc: '2.0', result } })
  })

  await page.addInitScript(({ sender, token }) => {
    let currentChain = '0x61'
    let addedChain = false
    const walletRequests: string[] = []
    Object.assign(window, {
      connectMode: 'reject',
      switchMode: 'reject',
      walletRequests,
      txAttempts: 0,
      armedPendingAtDispatch: null as string | null,
      dispatchedTo: null as string | null,
      ethereum: {
        on: () => {},
        removeListener: () => {},
        request: async ({ method, params }: { method: string, params?: unknown[] }) => {
          walletRequests.push(method)
          if (method === 'eth_chainId') {
            return Reflect.get(window, 'connectMode') === 'wrongChain' ? currentChain : '0x61'
          }
          if (method === 'eth_requestAccounts') {
            const mode = Reflect.get(window, 'connectMode')
            if (mode === 'reject') throw Object.assign(Error('Rejected'), { code: 4001 })
            if (mode === 'locked') return []
            if (mode === 'wrongChain') currentChain = '0x38'
            return [sender]
          }
          if (method === 'eth_accounts') {
            return Reflect.get(window, 'connectMode') === 'locked' ? [] : [sender]
          }
          if (method === 'wallet_switchEthereumChain') {
            const sw = Reflect.get(window, 'switchMode')
            if (sw === 'reject') throw Object.assign(Error('User rejected chain switch'), { code: 4001 })
            if (sw === 'addChain' && !addedChain) throw Object.assign(Error('Unrecognized chain'), { code: 4902 })
            currentChain = (params as [{ chainId: string }])[0].chainId
            return null
          }
          if (method === 'wallet_addEthereumChain') {
            addedChain = true
            return null
          }
          if (method === 'eth_sendTransaction') {
            const tx = (params as [{ to: string }])[0]
            Reflect.set(window, 'armedPendingAtDispatch', sessionStorage.getItem('veilpay.97.pending'))
            Reflect.set(window, 'dispatchedTo', tx.to)
            Reflect.set(window, 'txAttempts', Number(Reflect.get(window, 'txAttempts')) + 1)
            if (tx.to.toLowerCase() !== token.toLowerCase()) throw Error('Unexpected target ' + tx.to)
            throw Object.assign(Error('User rejected the request.'), { code: 4001 })
          }
          throw Error('Unexpected wallet request ' + method)
        },
      },
    })
  }, { sender, token })

  await page.route('**/assets/zama-*.js', route => {
    const real = JSON.stringify(route.request().url() + '?original')
    return route.fulfill({
      contentType: 'text/javascript',
      body: `
        import * as original from ${real}
        export * from ${real}
        export function createSession(ethereum, account) {
          const ctx = original.createWalletContext(ethereum, account)
          const wrapped = {
            ...ctx,
            sdk: {
              ...ctx.sdk,
              async encrypt(input) {
                if (input.contractAddress.toLowerCase() !== '${token.toLowerCase()}' ||
                    input.userAddress.toLowerCase() !== account.toLowerCase() ||
                    input.values.length !== 1 || input.values[0].value !== 100000n) {
                  throw Error('Unexpected encrypt input')
                }
                return { encryptedValues: ['0x' + 'ab'.repeat(32)], inputProof: '0x1234' }
              },
            },
          }
          return original.createSession(ethereum, account, wrapped)
        }`,
    })
  })

  await page.goto('/playground')
  await expect(page.getByText(/Verified on-chain at block/)).toBeVisible()

  const labStatus = page.locator('.pg-lab-tags .pill')
  await expect(labStatus).toHaveText('No wallet connected · BSC Testnet')
  // 1. User rejects wallet connection (4001)
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Wallet request cancelled.')
  await expect(page.getByRole('button', { name: 'Encrypt and send' })).toBeDisabled()

  await expect(labStatus).toHaveText('No wallet connected · BSC Testnet')
  // 2. Wrong chain (0x38): rejected switch stays disconnected; 4902 triggers addChain + switch to 0x61 and connects
  await page.evaluate(() => { Reflect.set(window, 'connectMode', 'wrongChain'); Reflect.set(window, 'switchMode', 'reject') })
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Wallet request cancelled.')
  await expect(page.getByRole('button', { name: 'Encrypt and send' })).toBeDisabled()

  await page.evaluate(() => Reflect.set(window, 'switchMode', 'addChain'))
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await expect(page.getByRole('button', { name: /Disconnect/ })).toBeVisible()
  await expect(labStatus).toHaveText('Connected wallet · live testnet')
  expect(await page.evaluate(() => Reflect.get(window, 'walletRequests'))).toContain('wallet_addEthereumChain')
  await page.getByRole('button', { name: /Disconnect/ }).click()

  await expect(labStatus).toHaveText('No wallet connected · BSC Testnet')
  // 3. Locked wallet exposes no account
  await page.evaluate(() => Reflect.set(window, 'connectMode', 'locked'))
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Select a test account on BSC testnet (97).')
  await expect(page.getByRole('button', { name: 'Encrypt and send' })).toBeDisabled()

  // 4. Connected wallet runs real zama.ts:send() -> writeContract -> eth_sendTransaction, arms awaiting-wallet, and rejects with 4001
  await page.evaluate(() => Reflect.set(window, 'connectMode', 'ok'))
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.locator('#recipient').fill(recipient)
  await page.locator('#amount').fill('0.10')
  await page.getByRole('button', { name: 'Encrypt and send' }).click()
  await expect(page.getByRole('alert')).toContainText('Wallet request cancelled.')
  // Send errors stay in the Send panel, next to the form that raised them
  await expect(page.locator('.panels section').first().getByRole('alert')).toContainText('Wallet request cancelled.')
  expect(await page.evaluate(() => Reflect.get(window, 'txAttempts'))).toBe(1)
  expect(await page.evaluate(() => Reflect.get(window, 'armedPendingAtDispatch'))).toBe('awaiting-wallet')
  expect((await page.evaluate(() => Reflect.get(window, 'dispatchedTo')) as string).toLowerCase()).toBe(token.toLowerCase())
  expect(await page.evaluate(() => sessionStorage.getItem('veilpay.97.pending'))).toBeNull()
  await expect(page.locator('.recovery')).toHaveCount(0)
  await expect(page.locator('.send-receipt')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Encrypt and send' })).toBeEnabled()
})
