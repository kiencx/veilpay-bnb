// Read only. Native Node 22, no wallet or RPC credentials needed.
import assert from 'node:assert/strict'
import { createPublicClient, http, parseAbi, toFunctionSelector } from 'viem'
import { bscTestnet } from 'viem/chains'

const client = createPublicClient({
  chain: bscTestnet,
  transport: http('https://bsc-testnet-rpc.publicnode.com', { timeout: 12000, retryCount: 1 }),
})
const wrapper = '0xbd875fbc6048461f703691793049da082cef9e78'
const underlying = '0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc'
const abi = parseAbi([
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function underlying() view returns (address)',
  'function rate() view returns (uint256)',
  'function mint(address,uint256)',
])
assert.equal(await client.getChainId(), 97)
const blockNumber = await client.getBlockNumber()
const read = (address, functionName) => client.readContract({ address, abi, functionName, blockNumber })
for (const [address, symbol] of [[wrapper, 'cUSDCMock'], [underlying, 'USDCMock']]) {
  assert.equal(await read(address, 'symbol'), symbol)
  assert.equal(await read(address, 'decimals'), 6)
}
assert.equal((await read(wrapper, 'underlying')).toLowerCase(), underlying)
assert.equal(await read(wrapper, 'rate'), 1n)
const implSlot = await client.getStorageAt({
  address: wrapper, blockNumber,
  slot: '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
})
const implementation = '0x' + implSlot.slice(-40)
const code = await client.getCode({ address: implementation, blockNumber })
assert.ok(code, 'Missing ERC-1967 implementation')
// Selector presence is a compatibility hint, not proof of behavior or ACL.
for (const signature of [
  'wrap(address,uint256)', 'confidentialTransfer(address,bytes32,bytes)',
  'confidentialTransferFrom(address,address,bytes32)', 'setOperator(address,uint48)',
  'confidentialBalanceOf(address)',
]) {
  assert.ok(code.includes(toFunctionSelector(signature).slice(2)), 'Missing selector: ' + signature)
}
const account = '0x0000000000000000000000000000000000001234'
await client.simulateContract({
  address: underlying, abi, functionName: 'mint', args: [account, 1000000n], account, blockNumber,
})
console.log({ chainId: 97, block: String(blockNumber), wrapper, underlying, implementation,
  decimals: 6, rate: 1, selectors: 5, mintSimulation: 'no revert', broadcast: false })
