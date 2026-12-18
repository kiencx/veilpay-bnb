// Independent, read-only check for the public part of the Phase 0 evidence.
import assert from 'node:assert/strict'
import {
  createPublicClient, decodeFunctionData, getAddress, http, isHash,
  parseAbi, parseEventLogs, zeroAddress, zeroHash,
} from 'viem'

const [hash, expectedSender, expectedRecipient] = process.argv.slice(2)
assert.ok(hash && isHash(hash) && expectedSender && expectedRecipient,
  'Usage: node scripts/check-transfer.mjs TX_HASH FROM TO')
const sender = getAddress(expectedSender)
const recipient = getAddress(expectedRecipient)
assert.ok(sender !== recipient && sender !== zeroAddress && recipient !== zeroAddress)
const token = getAddress('0xbd875fbc6048461f703691793049da082cef9e78')
const client = createPublicClient({ transport: http('https://bsc-testnet-rpc.publicnode.com') })
assert.equal(await client.getChainId(), 97)
const [tx, receipt] = await Promise.all([
  client.getTransaction({ hash }), client.getTransactionReceipt({ hash }),
])
assert.equal(receipt.status, 'success')
assert.equal(receipt.transactionHash, tx.hash)
assert.equal(receipt.blockHash, tx.blockHash)
assert.equal((await client.getBlock({blockNumber: receipt.blockNumber})).hash, receipt.blockHash)
assert.equal(getAddress(tx.from), sender)
assert.equal(getAddress(tx.to), token)
assert.equal(tx.value, 0n)
const abi = parseAbi([
  'function confidentialTransfer(address,bytes32,bytes) returns (bytes32)',
  'event ConfidentialTransfer(address indexed from, address indexed to, bytes32 indexed amount)',
])
const {args} = decodeFunctionData({abi, data: tx.input})
assert.equal(getAddress(args[0]), recipient)
assert.notEqual(args[1], zeroHash)
assert.notEqual(args[2], '0x')
const events = parseEventLogs({
  abi, eventName: 'ConfidentialTransfer',
  logs: receipt.logs.filter(log => getAddress(log.address) === token),
})
assert.equal(events.length, 1)
assert.equal(getAddress(events[0].args.from), sender)
assert.equal(getAddress(events[0].args.to), recipient)
assert.notEqual(events[0].args.amount, zeroHash)
console.log({hash, block: String(receipt.blockNumber), token, sender, recipient,
  event: 'ConfidentialTransfer', actualAmount: 'private, requires separate recipient verification'})
