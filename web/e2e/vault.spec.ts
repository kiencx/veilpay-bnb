import {expect,test} from '@playwright/test'

for(const width of [375,390,1440]){
  test('vault proof, keyboard navigation and disconnect at '+width,async({page})=>{
    await page.setViewportSize({width,height:850})
    await page.addInitScript(()=>{
      const listeners=new Map<string,()=>void>()
      Object.assign(window,{ethereum:{
        on:(name:string,cb:()=>void)=>listeners.set(name,cb),
        removeListener:(name:string)=>listeners.delete(name),
        request:async({method}:{method:string})=>{
          if(method==='eth_chainId')return '0x61'
          if(['eth_accounts','eth_requestAccounts'].includes(method))return ['0x0000000000000000000000000000000000000001']
          throw Error('Unexpected wallet request')
        },
      },change:()=>listeners.get('accountsChanged')?.()})
    })
    await page.goto('/app/vault')
    await expect(page.getByRole('heading',{name:'Monthly vault'})).toBeVisible()
    await expect(page.locator('.v2-proof a')).toHaveCount(4)
    await page.getByRole('button',{name:'Connect test wallet'}).press('Enter')
    await page.getByLabel('Employer address').fill('invalid')
    await page.getByText('Load month').click()
    await expect(page.getByText('Enter a valid employer address.')).toBeVisible()
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.evaluate(()=>Reflect.get(window,'change')())
    await expect(page.getByLabel('Employer address')).toHaveCount(0)
    await expect(page.getByRole('button',{name:'Connect test wallet'})).toBeVisible()
  })
}

// Exercise the real page and stylesheet with a deterministic chain adapter.
// Wallet ownership and receipt checks are covered separately in vaultChain.test.
test('preserves a reverted import, blocks overflow, isolates printing and recovers a receipt',async({page})=>{
  test.setTimeout(60000)
  const {build}=await import('vite')
  const result=await build({configFile:false,logLevel:'error',define:{'process.env.NODE_ENV':'"production"'},
    build:{write:false,lib:{entry:'./src/vaultPage.tsx',formats:['es']},rolldownOptions:{output:{codeSplitting:false}}},
    plugins:[{name:'vault-fixture',enforce:'pre',transform(code,id){
      if(id.endsWith('/vaultPage.tsx'))return code+`
        import React from 'react'
        import {createRoot} from 'react-dom/client'
        const root=createRoot(document.getElementById('root'))
        window.show=(account)=>root.render(<VaultPage wallet={{connection:{account,active:()=>true}}}/>)
        window.show('0x0000000000000000000000000000000000000001')
      `
      if(id.endsWith('/vaultChain.ts'))return `
        export const registry='0x0000000000000000000000000000000000000009'
        export const signingActive=()=>false,subscribePending=()=>()=>{},pendingSubmission=()=>window.pending
        export const fresh=async()=>{},vaultYear=()=>[],verifiedAppend=()=>false,releasePending=()=>{}
        export const canSeal=c=>c?.total<2n**64n
        export const sendVault=async()=>window.pending='0x'+(window.retry?'2':'1').repeat(64)
        export const confirmVault=async()=>{
          if(!window.retry)throw Error()
          window.pending=''
          return {status:'reverted',blockNumber:12n}
        }
        export const readVault=async(_,period)=>({period,
          owner:'0x0000000000000000000000000000000000000001',address:registry,
          blockNumber:11n,count:1n,rows:[{recipient:'0x0000000000000000000000000000000000000002',attempted:true}]
        })
        export const reveal=async()=>({total:2n**64n,rows:[{salary:1000000n,paid:1000000n}]})
      `
    }}]})
  const files=(Array.isArray(result)?result[0]:result).output
  await page.goto('/app/vault')
  await page.setContent('<div id="root"></div>')
  for(const f of files)if(f.type==='asset'&&f.fileName.endsWith('.css'))await page.addStyleTag({content:String(f.source)})
  for(const f of files)if(f.type==='chunk'&&f.isEntry)await page.addScriptTag({type:'module',content:f.code})
  page.on('dialog',d=>d.accept())
  const load=()=>page.getByText('Load month').click()
  await page.getByLabel('Payroll month').fill('2029-09')
  await page.getByText('Find vaults this year').click()
  await expect(page.getByText(/No vaults for this employer/)).toBeVisible()
  await load()
  await expect(page.getByRole('button',{name:'2029-09'})).toBeVisible()
  await expect(page.getByText(/No vaults for this employer/)).toHaveCount(0)
  const csv='name,address,salary\n'+[3,4,5,6].map(i=>',0x'+String(i).padStart(40,'0')+',1').join('\n')
  await page.getByLabel('Roster CSV').fill(csv)
  await page.getByText('Append next group').click()
  await expect(page.getByText('Check receipt')).toBeVisible()
  await page.evaluate(()=>Reflect.set(window,'retry',true))
  await page.getByText('Check receipt').click()
  await expect(page.getByLabel('Roster CSV')).toHaveValue(csv)
  const receipt=page.getByRole('link',{name:/View transaction/})
  await expect(receipt).toHaveAttribute('href',/0x1{64}$/)
  const firstLink=await receipt.elementHandle()
  await page.getByText('Append next group').click()
  await expect(receipt).toHaveAttribute('href',/0x2{64}$/)
  expect(await firstLink.evaluate(link=>link.isConnected)).toBe(false)
  await expect(page.getByLabel('Roster CSV')).toHaveValue(csv)
  await expect(page.getByRole('button',{name:'2029-09'})).toHaveCount(1)
  await page.getByText('Decrypt vault').click()
  await expect(page.getByText('Seal and set budget')).toBeDisabled()
  await expect(page.getByText(/Reset this draft/)).toBeVisible()
  await page.emulateMedia({media:'print'})
  await expect(page.locator('.v2')).toBeHidden()
  await page.emulateMedia({media:'screen'})
  await page.evaluate(()=>Reflect.get(window,'show')('0x0000000000000000000000000000000000000002'))
  await load()
  await page.getByText('Decrypt my payslip').click()
  await page.evaluate(()=>{window.print=()=>Reflect.set(window,'copy',document.querySelector('.vault-print')?.textContent)})
  await page.getByText('Print payslip').click()
  await expect.poll(()=>page.evaluate(()=>Reflect.get(window,'copy'))).toContain('Employer 0x0000000000000000000000000000000000000001')
  await expect(page.locator('.vault-print')).toHaveCount(0)
})
