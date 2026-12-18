# VeilPay payroll contracts

BSC Testnet 97 hosts two separate contracts. [VeilPayroll](../deployments/97.json) handles a single recipient. [VeilPayrollBatch](../deployments/97-batch.json) adds encrypted budgets and settlement for one to three recipients. See the [recorded receipts and decryption checks](../docs/TESTNET_EVIDENCE.md). The commands below run local tests only.

## Local verification

Run from `contracts/` with Node.js 22 and npm. The first build downloads Solidity 0.8.27. Forge is installed locally.

```sh
npm ci
npm run build
npm run fmt:check
npm test -- --offline
```

[Zama’s Forge library](https://docs.zama.org/protocol/solidity-guides/foundry) runs a cleartext simulation of FHE operations and permissions. The tests use a locally mintable subclass of OpenZeppelin ERC-7984. They exercise the transfer and operator implementation, simulated authorized and rejected decryptions, expired approvals, input proofs, duplicate protection and retries. They cannot establish live BSC token behavior or relayer availability.

OpenZeppelin Confidential Contracts 0.5.3 pins `@fhevm/solidity` 0.11.1, which lacks BSC configuration. The explicit npm override uses 0.14.9 from [Zama’s Foundry template](https://github.com/zama-ai/fhevm-foundry-template/blob/main/foundry.toml) for `ZamaBscConfig`. Recheck compatibility on any dependency upgrade.

## Phase 0 · VeilPayroll integration checklist

1. Use chain 97 and the [cUSDCMock address](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) linked by [Zama](https://www.zama.org/post/zama-developer-program-mainnet-season-6-build-confidential-finance-on-bnb-chain). Supply its address to the constructor. The local test chain 31337 accepts a fixture.
2. Check decimals and convert a positive salary into token units using bigint. Reject zero and values exceeding uint64 before encryption. Zero would otherwise consume the immutable entry.
3. The employer authorizes the payroll address with `setOperator(payroll, expiry)`. Use a short expiry in Unix seconds. [ERC-7984 operator approval](https://docs.openzeppelin.com/confidential-contracts/token) has no spending cap.
4. Encrypt a fresh uint64 with the payroll address and employer wallet. Call `pay(YYYYMM, recipient, encryptedSalary, proof)`. The employer is always the caller.
5. Read `getEntry(employer, YYYYMM, recipient)` for the salary and cumulative paid handles. The event `SettlementAttempted` includes the actual handle for this attempt. Both parties can request private decryption against the payroll address. A successful transaction can move zero tokens.
6. If underfunded, top up and call `retry(YYYYMM, recipient)` from the same employer. Only the encrypted outstanding balance is requested. Reconcile the receipt again, then revoke approval with `setOperator(payroll, 0)`.

The contract relies on the token returning the actual transfer amount bounded by the request and granting the operator transient access to that result. The Phase 0 testnet run verified the first payment and a zero-delta retry. Addresses, period, attempts, ciphertext handles and timing are public. Use test assets only.

## Phase 1 · VeilPayrollBatch (BSC Testnet)

This separate contract accepts one to three employees per employer and YYYYMM. It is [deployed on BSC Testnet](../deployments/97-batch.json). Never use the single-recipient address or its proofs for these calls.

1. Validate every row before encryption. Use integer units, six decimal places and strictly positive uint64 amounts. Reject a sum larger than uint64 because no budget can cover it. Reject duplicate recipients. Pack fresh salary handles and budget in one proof for this employer and the grouped contract. Each handle can be used once.
2. Call createRun, or updateDraft before settlement. Read getRun and getEncryptedSummary. **Require the employer to decrypt and confirm budgetValid before signing settle.** Correct an invalid salary with updateDraft using fresh inputs. increaseBudget accepts an absolute ceiling, never a delta, and takes the encrypted maximum.
3. The first non-reverting settle locks the entire roster and grants employees access to their own entries even if it moved zero tokens. A zero salary blocks the whole run permanently once locked. A low budget can still be increased. Only settle after a successful preflight.
4. With a short operator grant, settle a nonempty subset of existing recipients. Each attempt uses the unpaid difference and records the returned amount. Query getEntry for each employee and reconcile cumulative paid before repeating. A reverted transaction rolls the entire attempted subset back. Revoke operator permission after use.
5. Read [group acceptance cases](../docs/PHASE1_QA.md). The local Forge fixture simulates FHE. The [testnet evidence](../docs/TESTNET_EVIDENCE.md) records gas measurements for a separate funded run.

~~~sh
npm test -- --offline --match-contract VeilPayrollBatchTest
~~~
