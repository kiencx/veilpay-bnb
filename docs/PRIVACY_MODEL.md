# Privacy Model & Threat Boundaries — VeilPay

## 1. Core Guarantee vs. Explicit Metadata Boundary

VeilPay provides **confidential payroll amounts**, **not wallet anonymity**.

| Layer | Status | Details |
|---|---|---|
| Individual salaries (`entry.salary`) | **Encrypted (ACL)** | `euint64` ciphertext; decryptable only by the employer and (after settlement locks the run) that specific recipient. |
| Cumulative & attempt payments (`entry.paid`, `actual`) | **Encrypted (ACL)** | `euint64` ciphertext; decryptable only by the employer and that specific recipient. |
| Approved budget & totals (`budget`, `totalSalary`, `totalPaid`, `budgetValid`) | **Encrypted (ACL)** | `euint64` / `euint128` / `ebool`; decryptable **only by the employer**. Never granted to employees or observers. |
| Wallet addresses, payroll period (`YYYYMM`), batch size (1–3) | **Public on-chain** | Visible in transaction calldata, events (`RunCreated`, `EntryLocked`, `SettlementAttempted`), and `getRun()`. |
| Ciphertext handles (`bytes32`), gas usage, block numbers, timestamps | **Public on-chain** | Opaque handles do not reveal plaintext values, though handle changes indicate state mutations. |
| Public token prep (`USDCMock` `mint`, `approve`, `wrap`) | **Public on-chain** | Standard ERC-20 setup amounts are visible on BscScan prior to entering `cUSDCMock`. |
| Employee names & CSV contents | **Memory-only (off-chain)** | Never written on-chain, never persisted to disk/storage, wiped on reload or wallet change. |

## 2. Role-Based Visibility Matrix (`VeilPayrollBatch`)

| Data Item | Employer | Employee (Self) | Coworker (Other Employee) | Public Observer |
|---|---|---|---|---|
| Draft salaries (before first `settle`) | Decryptable | Denied (`NotEntitledError`) | Denied (`NotEntitledError`) | Denied (`NotEntitledError`) |
| Own locked `salary`, `paid`, `actual` | Decryptable | Decryptable | Denied (`NotEntitledError`) | Denied (`NotEntitledError`) |
| Coworker's locked `salary`, `paid`, `actual` | Decryptable | Denied (`NotEntitledError`) | Decryptable (own only) | Denied (`NotEntitledError`) |
| `budget`, `totalSalary`, `totalPaid`, `budgetValid` | Decryptable | Denied (`NotEntitledError`) | Denied (`NotEntitledError`) | Denied (`NotEntitledError`) |
| Receipts, addresses, period, gas, opaque handles | Public | Public | Public | Public |

### Live BSC Testnet 97 ACL Proof
On the recorded December 2026 run (16 handles total across 3 recipients + 4 summary fields, checked at block `148938783`):
- **Employer** decrypted all 16 handles cleanly.
- **Recipient A** decrypted their own 4 handles (`salary`, first `actual`, zero `retry`, cumulative `paid`) and received explicit Zama `NotEntitledError` on all 12 unauthorized handles (coworkers' entries + employer summary).
- **Public Observer** received explicit Zama `NotEntitledError` on all 16 handles.

## 3. On-Chain Cryptographic & ACL Safeguards

1. **No Shared Encrypted Handles Across Roles**:
   - Every external input handle is tracked in `usedInputs[bytes32]` and rejected on reuse (`ReusedInput`), preventing an employer from binding the same handle to two employees, two periods, or both a salary and a budget.
   - Initial per-entry zero `paid` is derived via `FHE.sub(salary, salary)` rather than sharing a single `FHE.asEuint64(0)` handle, ensuring granting `entry.paid` to Employee A never exposes a handle shared with Employee B.
2. **Deferred Employee ACL Grants**:
   - During draft creation (`createRun`) and draft edits (`updateDraft`), only `address(this)` and `msg.sender` receive `FHE.allow`.
   - Recipients receive `FHE.allow(entry.salary, recipient)` and `FHE.allow(entry.paid, recipient)` **only when `settle()` locks the roster** (`settlementStarted = true`), so employees removed during a draft edit never gain access to prior draft salaries.
3. **Transient Token Grants Only**:
   - `settle()` uses `FHE.allowTransient(requested, address(token))` rather than permanent `FHE.allow`, limiting the token contract's handle access strictly to the current transaction.
4. **Distinguishing ACL Denial from Operational Errors**:
   - The frontend treats **only** Zama's `NotEntitledError` (validated post-relayer with `verifyWallet()`) as a proven ACL denial. Wallet cancellations (`4001`), RPC timeouts, disconnected providers, or network errors are reported as inconclusive errors and never presented as privacy proof.

## 4. Client-Side Confidentiality Invariants

- **Zero persistent plaintext**: `web/src` contains zero `localStorage` calls, zero `console.*` logs, zero `innerHTML`/`dangerouslySetInnerHTML`, and zero plaintext URL params.
- **Strict `sessionStorage` scope**: Only public transaction hashes or the string `'awaiting-wallet'` are stored under `veilpay.97.*` recovery keys (`recovery.ts`, `payrollRecovery.ts`), with fail-closed `readSubmissionStrict` handling on `SecurityError`.
- **Session privacy.** The app keeps amounts in memory. Closing a view hides its results. Employer drafts (including salaries and budget copied by Edit draft) and verified payroll data can remain in memory across employer pages. Leave the workspace or disconnect to end that session. Wallet and network changes and pagehide invalidate it. Recovery uses sessionStorage for public transaction hashes and pending markers only. It cannot coordinate separate tabs. Check wallet activity before retrying.
- **Print isolation**: `@media print` hides employer/playground sensitive panels except on the dedicated Employee Portal payslip print view (`/employee`).
- **Untrusted data validation**: Validates chain ID `97`, receipt hash/block completeness, PublicNode `RunCreated`/`EntryLocked` log arguments, unique ciphertext handles per snapshot, and `uint64`/`uint128` decrypted bounds.

## 5. Residual Risks & Operational Caveats

- **Permanent FHEVM ACL Grants**: Once `FHE.allow` is called on a handle (at lock time), Zama FHEVM ACL permissions cannot be revoked.
- **ERC-7984 Operator Scope**: `cUSDCMock.setOperator(VeilPayrollBatch, expiry)` authorizes full encrypted token transfers until `expiry` (not a per-amount allowance). VeilPay mitigates this with a 10-minute window and explicit revoke prompts, and recommends revoking immediately after settlement.
- **Timing & Correlation Analysis**: Observing repeated monthly transactions between the same addresses, batch counts, and public `USDCMock` wrap amounts can leak coarse organizational metadata even though transfer amounts remain encrypted.
- **Relayer & Coprocessor Trust**: Availability and user decryption depend on Zama's BSC Testnet FHEVM coprocessor and relayer infrastructure.
- **Unaudited Code**: Contracts and frontend have passed internal security audits and automated test suites, not an external security audit. Use disposable BSC Testnet 97 assets only.
