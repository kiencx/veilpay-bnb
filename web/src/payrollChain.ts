import { NotEntitledError } from '@zama-fhe/sdk'
import {
  createPublicClient, encodeFunctionData, getAddress, http, isAddressEqual, isHash, keccak256,
  parseAbi, parseAbiItem, parseEventLogs, stringToHex, toHex, TransactionReceiptNotFoundError, zeroHash,
  type Address, type EIP1193Provider, type Hash,
} from 'viem'
import deployment from '../../deployments/97-batch.json'
import { batchAbi } from './batch'
import { batchAddress, underlyingAddress } from './record'
import { chain, recipientAddress, rpc, TOKEN, UserError } from './transfer'
import { createWalletContext } from './zama'
import { MAX_OPERATOR_UNTIL } from './payrollForm'
import type { Action, Draft, PayrollClient, PrivateRun, PublicRun, TreasurySnapshot } from './payrollTypes'

const indexer = createPublicClient({ chain, transport: http('https://bsc-testnet-rpc.publicnode.com') })
const created = parseAbiItem('event RunCreated(address indexed employer, uint32 indexed period)')
const operatorSet = parseAbiItem('event OperatorSet(address indexed holder, address indexed operator, uint48 until)')
const start = BigInt(deployment.startBlock)
const abi = parseAbi([
  'function getEntry(address employer,uint32 period,address recipient) view returns ((bytes32 salary,bytes32 paid))',
  'function createRun(uint32,address[],bytes32[],bytes32,bytes)',
  'function updateDraft(uint32,address[],bytes32[],bytes32,bytes)',
  'function increaseBudget(uint32,bytes32,bytes)',
  'function settle(uint32,address[]) returns (bytes32[])',
  'function setOperator(address,uint48)',
  'function isOperator(address,address) view returns (bool)',
  'function balanceOf(address) view returns (uint256)',
  'function confidentialBalanceOf(address) view returns (bytes32)',
])
function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new UserError(message)
}
function validPeriod(period: number) {
  check(Number.isInteger(period) && period >= 100001 && period < 1000000 &&
    period % 100 >= 1 && period % 100 <= 12, 'Choose a valid payroll month.')
}
function checkAmount(n: bigint) {
  check(n > 0n && n < 2n ** 64n, 'Amount is outside the confidential token range.')
}
export function validateDraft(account: Address, draft: Draft) {
  validPeriod(draft.period)
  checkAmount(draft.budget)
  check(draft.rows.length >= 1 && draft.rows.length <= 3, 'Choose one to three recipients.')
  const seen = new Set<string>()
  let total = 0n
  for (const {recipient, salary} of draft.rows) {
    const addr = recipientAddress(recipient, account)
    check(!([TOKEN, batchAddress] as const).some(contract => isAddressEqual(addr,contract)), 'Use a recipient wallet.')
    check(!seen.has(addr), 'Each wallet can appear only once.')
    seen.add(addr)
    checkAmount(salary)
    total += salary
  }
  checkAmount(total)
}

async function snapshot(account: Address, period: number, minimum: bigint) {
  validPeriod(period)
  const blockNumber = await rpc.getBlockNumber({cacheTime:0})
  check(blockNumber >= minimum, 'RPC is behind the confirmed payroll state. Retry shortly.')
  const params = { address:batchAddress, blockNumber, args:[account, period] } as const
  const [recipients,locked] = await rpc.readContract({...params,abi:batchAbi,functionName:'getRun'})
  if (!recipients.length) return null
  check(recipients.length <= 3, 'Unexpected roster size.')
  const [summary, ...entries] = await Promise.all([
    rpc.readContract({...params,abi:batchAbi,functionName:'getEncryptedSummary'}),
    ...recipients.map(recipient => rpc.readContract({
      address:batchAddress, blockNumber, abi, functionName:'getEntry',args:[account,period,recipient],
    })),
  ])
  const handles = [...Object.values(summary),...entries.flatMap(row=>[row.salary,row.paid])]
  check(handles.every(h=>isHash(h) && h !== zeroHash) && new Set(handles).size === handles.length,
    'Incomplete payroll state. Refresh the month.')
  const fingerprint = keccak256(stringToHex(JSON.stringify([account,period,recipients,locked,handles])))
  const run: PublicRun = {block:blockNumber, period, locked, recipients:[...recipients], fingerprint}
  return {run, summary, entries, handles}
}

export function createPayrollClient(provider: EIP1193Provider, account: Address, connected = () => true): PayrollClient {
  let closed = false
  const {dispatch, verifyWallet, sdk, close} = createWalletContext(provider, account, connected)
  // A lagging node can return a consistent fingerprint from before settlement.
  let receiptBlock = 0n
  let verified: PrivateRun | undefined
  let knownOperatorUntil: number | undefined
  async function current(run: PublicRun) {
    const state = await snapshot(account,run.period,run.block > receiptBlock ? run.block : receiptBlock)
    check(state && state.run.fingerprint === run.fingerprint, 'Payroll changed. Reload and review the latest amounts.')
    return state
  }
  async function operator() {
    await verifyWallet()
    const granted = await rpc.readContract({address:TOKEN,abi,functionName:'isOperator',args:[account,batchAddress]})
    await verifyWallet()
    if (!granted) knownOperatorUntil = undefined
    return granted
  }
  async function treasury(): Promise<TreasurySnapshot> {
    await verifyWallet()
    const [id, block] = await Promise.all([rpc.getChainId(), rpc.getBlockNumber({ cacheTime: 0 })])
    check(id === chain.id && block >= start, 'Check your network and refresh treasury balances.')
    const [bnb, usdc, handle] = await Promise.all([
      rpc.getBalance({ address: account, blockNumber: block }),
      rpc.readContract({ address: underlyingAddress, abi, functionName: 'balanceOf', args: [account], blockNumber: block }),
      rpc.readContract({ address: TOKEN, abi, functionName: 'confidentialBalanceOf', args: [account], blockNumber: block }),
    ])
    check(typeof bnb === 'bigint' && bnb >= 0n && typeof usdc === 'bigint' && usdc >= 0n && isHash(handle),
      'Couldn’t verify treasury balances. Try refreshing.')
    await verifyWallet()
    return { block, bnb, usdc, handle }
  }
  async function encrypt(amounts: bigint[]) {
    await verifyWallet()
    return sdk.encrypt({
      contractAddress:batchAddress, userAddress:account,
      values:amounts.map(value=>({type:'euint64' as const,value})),
    })
  }
  async function prepare(action: Action) {
    switch (action.kind) {
      case 'create':
      case 'update': {
        const draft = structuredClone(action.draft)
        validateDraft(account,draft)
        if (action.kind === 'update') {
          check(action.run.period === draft.period && !(await current(action.run)).run.locked, 'Draft is locked or the month changed.')
        } else check(!(await snapshot(account,draft.period,receiptBlock)), 'This month exists. Load it before editing.')
        const {encryptedValues,inputProof} = await encrypt([...draft.rows.map(r=>r.salary),draft.budget])
        return encodeFunctionData({abi,functionName:action.kind === 'create'?'createRun':'updateDraft',
          args:[draft.period,draft.rows.map(r=>r.recipient),encryptedValues.slice(0,-1),encryptedValues[draft.rows.length],inputProof]})
      }
      case 'increase': {
        checkAmount(action.budget)
        const {encryptedValues,inputProof} = await encrypt([action.budget])
        return encodeFunctionData({abi,functionName:'increaseBudget',args:[action.run.period,encryptedValues[0],inputProof]})
      }
      case 'grant':
      case 'revoke': {
        const until = action.kind === 'grant' ? Number((await rpc.getBlock()).timestamp) + 600 : 0
        return encodeFunctionData({abi,functionName:'setOperator',args:[batchAddress,until]})
      }
      case 'settle': {
        const run = verified
        check(run && run.fingerprint === action.run.fingerprint && run.valid, 'Decrypt and verify this budget first.')
        validateDraft(account,run)
        const targets = action.recipients.map(r=>getAddress(r))
        check(targets.length && new Set(targets).size === targets.length &&
          targets.every(r=>run.rows.some(row=>row.recipient===r && row.paid<row.salary)), 'Choose only unpaid recipients.')
        check(await operator(), 'Operator access expired. Grant access again.')
        return encodeFunctionData({abi,functionName:'settle',args:[run.period,targets]})
      }
    }
  }
  let writing = false
  return {
    close() {closed=true;verified=undefined;knownOperatorUntil=undefined;close()},
    operator,
    operatorUntil: () => (closed || !connected() ? undefined : knownOperatorUntil),
    treasury,
    async decryptBalance(snapshot) {
      check(isHash(snapshot.handle) && snapshot.handle !== zeroHash, 'No confidential balance to decrypt yet.')
      const current = await treasury()
      check(current.block >= snapshot.block && current.handle === snapshot.handle && current.handle !== zeroHash,
        'Treasury balance changed. Refresh and decrypt again.')
      // Keep confidential balances out of the long-lived employer SDK cache.
      const isolated = createWalletContext(provider, account, () => !closed && connected())
      const values = await isolated.sdk.decryption.decryptValues([{ contractAddress: TOKEN, encryptedValue: current.handle }]).catch(async error => {
        await verifyWallet()
        if (error instanceof NotEntitledError) throw new UserError('Access denied for this balance. Check your wallet or retry after finality.')
        throw error
      }).finally(isolated.close)
      const balance = values[current.handle]
      check(typeof balance === 'bigint' && balance >= 0n && balance < 2n ** 64n,
        'Couldn’t verify your confidential balance. Refresh and try again.')
      const after = await treasury()
      check(after.block >= current.block && after.handle === current.handle,
        'Treasury balance changed while decrypting. Refresh and try again.')
      return { ...after, balance }
    },
    async load(period) {
      await verifyWallet()
      return (await snapshot(account,period,receiptBlock))?.run ?? null
    },
    async decrypt(run) {
      const state = await current(run)
      await verifyWallet()
      const values = await sdk.decryption.decryptValues(state.handles.map(encryptedValue=>({contractAddress:batchAddress,encryptedValue})))
      await current(state.run)
      await verifyWallet()
      const amount = (h: Hash, max: bigint) => {
        const v = values[h]
        check(typeof v === 'bigint' && v >= 0n && v < max,'Could not verify every amount. Try again.')
        return v
      }
      const rows = state.entries.map((row,i)=>({
        recipient:state.run.recipients[i],salary:amount(row.salary,2n**64n),paid:amount(row.paid,2n**64n),
      }))
      const {budget,budgetValid,totalPaid,totalSalary} = state.summary
      const result = {
        ...state.run,rows,budget:amount(budget,2n**64n),
        totalSalary:amount(totalSalary,2n**128n),totalPaid:amount(totalPaid,2n**128n),
      }
      const valid = values[budgetValid]
      check(typeof valid === 'boolean' && valid === (rows.every(r=>r.salary>0n) && result.totalSalary<=result.budget)
        && rows.every(r=>r.paid<=r.salary) && result.totalPaid<=result.budget
        && rows.reduce((sum,r)=>sum+r.paid,0n)===result.totalPaid
        && rows.reduce((sum,r)=>sum+r.salary,0n)===result.totalSalary,'Inconsistent payroll results. Refresh before continuing.')
      verified = {...result,valid}
      return structuredClone(verified)
    },
    async send(action,beforeWallet) {
      check(!writing,'A wallet request is still open.')
      writing = true
      try {
        await verifyWallet()
        const request = structuredClone(action)
        const to = request.kind==='grant'||request.kind==='revoke'?TOKEN:batchAddress
        if(request.kind!=='revoke') {
          const code = await rpc.getCode({address:batchAddress})
          check(code && keccak256(code)===deployment.runtimeHash,'Unexpected payroll deployment. Stop and check the network.')
        }
        const data = await prepare(request)
        const gasEstimate = await rpc.estimateGas({account,to,data,value:0n})
        if('run' in request) await current(request.run)
        await verifyWallet()
        return await dispatch({to,data,gas:toHex(gasEstimate*125n/100n+8000n)},beforeWallet)
      } finally {writing=false}
    },
    async receipt(hash) {
      try {
        const result = await rpc.getTransactionReceipt({hash})
        check(result.transactionHash === hash && typeof result.blockNumber === 'bigint' && result.blockNumber > 0n &&
          (result.status === 'success' || result.status === 'reverted'), 'Incomplete receipt. Check again before proceeding.')
        const target = result.to
        check(isAddressEqual(result.from,account) && target && ([TOKEN,batchAddress] as const).some(a=>isAddressEqual(a,target)),
          'Receipt belongs to another wallet or contract. Check the explorer.')
        if (result.status === 'success' && isAddressEqual(target, TOKEN) && !closed && connected()) {
          let nextUntil: number | undefined
          if (Array.isArray(result.logs)) {
            try {
              const parsed = parseEventLogs({ abi: [operatorSet], logs: result.logs, strict: true })
              for (const log of parsed) {
                if (log.removed) { nextUntil = undefined; break }
                if (isAddressEqual(log.address, TOKEN) && isAddressEqual(log.args.holder, account) &&
                  isAddressEqual(log.args.operator, batchAddress) && Number.isInteger(log.args.until)) {
                  nextUntil = log.args.until > 0 && log.args.until <= MAX_OPERATOR_UNTIL ? log.args.until : undefined
                }
              }
            } catch {
              nextUntil = undefined
            }
          }
          knownOperatorUntil = nextUntil
        }
        // Both payroll and token operator receipts bound subsequent payroll snapshots.
        if (result.status === 'success' && result.blockNumber > receiptBlock) {
          receiptBlock = result.blockNumber
        }
        return result.status
      } catch(error) {
        if(error instanceof TransactionReceiptNotFoundError) return 'pending'
        throw error
      }
    },
    block:()=>indexer.getBlockNumber({cacheTime:0}),
    async history(from,to) {
      check(from>=start && to>=from && to-from<1000n,'Select up to 1,000 blocks.')
      await verifyWallet()
      check(await indexer.getChainId()===97,'Unexpected history network.')
      const logs = await indexer.getLogs({address:batchAddress,event:created,args:{employer:account},fromBlock:from,toBlock:to,strict:true})
      const events = logs.map(({address,args,blockNumber,transactionHash,removed})=>{
        check(!removed && isAddressEqual(address,batchAddress) && isAddressEqual(args.employer,account) &&
          isHash(transactionHash) && typeof blockNumber==='bigint' && blockNumber>=from && blockNumber<=to,
        'Couldn’t verify payroll history. Try a direct month lookup.')
        validPeriod(args.period)
        return {period:args.period,hash:transactionHash,block:blockNumber}
      }).reverse()
      await verifyWallet()
      return events
    },
  }
}
