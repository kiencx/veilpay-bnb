# Test & Verification Plan — VeilPay

## 1. Evidence Separation Standard

VeilPay strictly separates four distinct verification tiers and never conflates one with another:

1. **Local Forge Simulation (`contracts/`)**: Uses `@fhevm/forge` cleartext FHE simulation and a locally mintable ERC-7984 mock to verify Solidity invariants, ACL permissions, revert atomicity, and fuzz bounds. Does not prove live BSC relayer availability.
2. **Automated Frontend Unit & E2E Tests (`web/`)**: Vitest unit tests and Playwright Chrome E2E tests against the production Vite bundle using isolated mocked EIP-1193 wallets, mocked Zama SDK boundaries, and mocked RPC responses.
3. **Live Read-Only BSC Testnet 97 Replay & Benchmarks (`broadcast: false`)**: Public RPC scripts (`web/scripts/check-*.mjs`), live Chrome read-only route checks, and real browser `@zama-fhe/sdk` WASM encryption + live chain-97 `eth_estimateGas` stopped prior to wallet dispatch.
4. **Live Signed BSC Testnet 97 Receipts**: Actual deployed contracts, 7 `VeilPayrollBatch` lifecycle txs, 5 `VeilPayroll` Phase 0 txs, 1 direct `cUSDCMock` transfer, a separate 5-transaction Chrome rehearsal for `202701`, and a real Zama relayer 16-handle ACL matrix recorded in [`TESTNET_EVIDENCE.md`](TESTNET_EVIDENCE.md).

---

## 2. Smart Contract Matrix (`SC-01..SC-15`)

Run via:
```sh
cd contracts && npm run fmt:check && npm run build && npm test -- --offline
```

**Latest Verified Result:** **25/25 PASS** (`10 VeilPayrollTest` + `15 VeilPayrollBatchTest`, including two 32-run fuzz suites).
**Earlier Forge coverage run (`VeilPayrollBatch.sol`)** **100.00% lines** (113/113), **100.00% statements** (147/147), **100.00% branches** (14/14), **100.00% functions** (15/15). (`VeilPayroll.sol`: 100.00% lines 34/34 & functions 6/6.)

| ID | Requirement | Covered By (`VeilPayrollBatch.t.sol` / `VeilPayroll.t.sol`) |
|---|---|---|
| `SC-01` | Valid period & run creation | `testBudgetGuardShortfallTopUpAndFundedRetries`, `testConfidentialPaymentAndReceipt` |
| `SC-02` | Reject duplicate period per employer | `testCallerAndPeriodScopeAndDuplicateProtection`, `testRejectDuplicateEvenWithNewInput` |
| `SC-03` | Reject duplicate / invalid recipients | `testInvalidPeriodsSizesAndRecipients`, `testBadSubsetNeverLocksOrTransfers` |
| `SC-04` | Reject unauthorized caller / foreign employer scope | `testCallerAndPeriodScopeAndDuplicateProtection`, `testUnauthorizedRetry` |
| `SC-05` | Over-budget run transfers 0 | `testBudgetGuardShortfallTopUpAndFundedRetries` |
| `SC-06` | Exact-budget run settles exact amounts | `testBudgetGuardShortfallTopUpAndFundedRetries` |
| `SC-07` | Retry already-paid run moves 0 (no double pay) | `testBudgetGuardShortfallTopUpAndFundedRetries`, `testFuzzReplayingFundedPaymentPreservesBalances` |
| `SC-08` | Shortfall top-up & partial transfer accumulation | `testBudgetGuardShortfallTopUpAndFundedRetries`, `testNonzeroPartialTransfersAccumulateUntilPaid` |
| `SC-09` | Reject missing / wrong / mixed / reused input proofs | `testRejectMissingWrongAndMixedProofsWithoutReplacingDraft`, `testNeverShareAnInputAcrossEmployeesBudgetOrPeriods` |
| `SC-10` | Expired / revoked operator rolls back atomically | `testExpiredAndRevokedOperatorRollBackThenResume`, `testRevertOnSecondTransferRollsBackFirstTransferAndGrants` |
| `SC-11` | Employees cannot decrypt coworkers' handles | `testEmployeeEmployerAndObserverPermissions`, `testOtherEmployeeAndObserverCannotDecrypt` |
| `SC-12` | Foreign employer & observer cannot decrypt handles | `testEmployeeEmployerAndObserverPermissions`, `testCallerAndPeriodScopeAndDuplicateProtection` |
| `SC-13` | `uint64` overflow & zero-salary & batch-size guards | `testWidenBeforeAddingBeyondUint64`, `testZeroSalaryBlocksWholeRunEvenAfterBudgetIncrease`, `testInvalidPeriodsSizesAndRecipients` |
| `SC-14` | Reject draft modification after settlement locks | `testReplaceDraftThenLockAndPayOverlappingSubsets` |
| `SC-15` | Repeated fuzz retries never exceed obligations | `testFuzzRetriesNeverExceedObligations` (32 runs), `testRestrictTokenAndChain` |

---

## 3. Frontend Unit Test Suite (`web/src/*.test.ts`)

On 18 Dec 2026 (after the UI/UX upgrade), `cd web && npm test` passed **82/82 tests in 11 files**. Tier 2: pure functions and mocked boundaries only.

- `batch.test.ts` (3) — Batch ABI decoding & recorded receipt event verification.
- `employeeChain.test.ts` (7) — Employee `EntryLocked` paging with a fixed head and up to three 1,000-block windows on **Latest blocks**, untrusted employer/period log filtering, own-entry lookup, and handle integrity.
- `focusRescue.test.ts` (4) — New. When a focused control is disabled or replaced (Decrypt, Reload, Refresh, closing a dialog), focus moves to the nearest surviving region instead of falling to the page; it never steals focus the user moved elsewhere.
- `payrollChain.test.ts` (14) — Grant receipt parsing, simulated external renewal, `PublicRun`/`TreasurySnapshot` block pinning, handle uniqueness, `uint64`/`uint128` decrypted bounds, PublicNode `RunCreated` validation, and `formatBnb`.
- `payrollForm.test.ts` (12) — CSV parsing (quoted names, malformed lines), duplicate/zero/self/overflow validation, BigInt `paymentProgress()` (paid ÷ total salary, floor, never rounds a partial payment to 100%, empty at 0, `—` for a zero total, over-paid clamp; salary 100 / budget 200 / paid 100 = 100%) and `budgetCheck()` (within / over / invalid / missing).
- `payrollRecovery.test.ts` (7) — Employer fail-closed `sessionStorage` pending marker lifecycle.
- `playgroundBatch.test.ts` (4) — Three-role recorded-run snapshot loading, handle uniqueness, decrypted bounds, and the synthetic `simulateSettlement()` demo (budget 99 blocks a 100 total; budget 100 with balance 75 pays A and B and leaves C owed 25; a 25 top-up pays only C, A and B +0).
- `recovery.test.ts` (7) — EIP-1193 `4001`/`4902` error classification, `replacementGuard` malformed-hash rejection, and `readSubmissionStrict` error propagation.
- `transfer.test.ts` (13) — Exact 2–6 decimal token formatting, direct ERC-7984 amount parsing, recipient address validation, `readTransfer` receipt hash/block/event checks, and `walletRole` classification.
- `walletBoundary.test.ts` (4) — Wallet session isolation, post-relayer `verifyWallet()`, and `NotEntitledError` vs error boundary.
- `walletHint.test.ts` (1) — Identifies wallet prompts and excludes local encryption and receipt polling.

---

## 4. Playwright Chrome E2E Suite (`web/e2e/*.spec.ts`)

On 18 Dec 2026 (after the UI/UX upgrade), `cd web && npm run lint && npm run typecheck && npm test && npm run build && npm run test:e2e -- --workers=3` passed **154/154 tests in 9 specs**. Tier 2: every test simulates the wallet (injected EIP-1193 / EIP-6963 fixtures), RPC responses and, where needed, the Zama decryption boundary against the production bundle. No test signs or sends a transaction. At **375×812**, `site.spec.ts` checks horizontal overflow on all 12 routes while disconnected and six workspace views while connected. Tests at **390, 768 and 1440px** cover selected views.

- `demo.spec.ts` (10) — New. `/playground#demo` with every network request aborted and no wallet: Budget 99 → Shortfall (balance 75, C owed 25) → `Add 25.00 and retry` (only C changes) → `Restart demo` at 1440 and 390, primary action visible before scrolling, no wallet call, no Zama/WASM request, empty storage; recorded settle/retry links still open and `See testnet evidence` focuses `#proof`; in-page Demo / Proof / Transfer lab anchors keep Back and move focus; stacked mobile tables; motion limited to the changed row and off under reduced motion; `0xinvalid` error at the hash field with `aria-invalid` and focus; `Load sample direct transfer` reads the Phase 0 receipt; a direct visit to `#demo` focuses the demo so two Tabs reach the primary action; the sticky in-page nav never covers a control reached with Shift+Tab.
- `employee.spec.ts` (13) — Employee `Latest blocks` backscan, `First blocks` and paged `EntryLocked` discovery, found payslips first and newest first, lookup first with the scanned range when nothing is found, direct lookup (draft/missing), rejected permit (`4001`), own-entry decryption, Decrypt / Hide / Reload keep focus, stale-response cancellation on `accountsChanged`/`chainChanged`/route navigation/browser Back, payslip recheck with print DOM and CSS isolation, and even wrapping of full addresses at 375px. Native print preview and PDF pagination still need visual inspection.
- `fund.spec.ts` (15) — Standalone `/fund.html` wallet/chain-97 guards, simulated Mint/Approve/Wrap calldata, receipts and button progression, display-only Mint → Approve → Wrap stepper with back links and no React/Zama, malformed hash & incomplete receipt holds, superseded prompts, `SecurityError` fail-closed recovery, and the wallet card (plain states in the body font, address in mono, wrapped evenly).
- `lab.spec.ts` (10) — Standalone ERC-7984 simulated send, in-panel confirmation, public receipt inspection, pre-broadcast rejection, recovery hold across reload/bfcache, mid-prompt storage clear, `SecurityError` fail-closed reconciliation, and superseded prompt guards.
- `payroll.spec.ts` (21) — Three-step wizard (Month & budget → Roster → Review), CSV guidance next to Import and placeholder rejection, per-person grouping on mobile, 390px validation focus, draft edit, budget check, salary 100 / budget 200 / paid 100 = 100% paid, masked amounts before decryption, grant modal scope (every period, no amount cap, up to 10 minutes), settling 2 of 3 with the roster-lock warning, settle/reconcile/retry, revoke, focus after create/grant/settle/Decrypt/Reload/Escape, history rows (created / locked / unverified, payment never inferred from events), recovery holds, bfcache, and `@media print` isolation.
- `playground.spec.ts` (6) — Recorded December run roles, simulated observer `NotEntitledError`, wallet prompt reminder, keyboard demo tabs, handle wrapping, tab/disconnect/bfcache wipe, and handle-mutation rejection.
- `providers.spec.ts` (11) — Simulated EIP-6963 wallet selection, misleading legacy flags, wrong-network recovery, keyboard cancellation, funding session changes, and `/connect` permissions copy with the matching remedy highlighted and Escape returning focus. For manual QA, enable multiple extensions, choose MetaMask and confirm only that wallet opens. Check the extension identity before approving any request.
- `site.spec.ts` (30) — Landing (`Try the demo` / `Open dashboard`, title, network and primary CTA above the fold at 375 and 1440, no Zama/WASM, CTA note contrast), `/app` Dashboard with role entry points above the archived run, `/docs` contents, registry and fallback, keyboard skip-link focus, responsive 390/768/1440px, even wrapping of addresses and handles at 375/390/768/1440, `/connect` chain-97 guard, EIP-1193 `4902` `addChain`, manual chain-switch recovery, wallet lock, and tab close/reopen.
- `treasury.spec.ts` (13) — Block-pinned `tBNB`/`USDCMock`/`cUSDCMock` decryption, cUSDCMock and operator access above tBNB/USDCMock, `NotEntitledError`, receipt recovery, external renewal in both Payroll and Treasury, operator revoke (visible even when balances fail), pending-hold disable, sidebar draft preservation, and 390/768/1440px checks.

To reproduce a renewal without signing, run `cd web && npm run test:e2e -- e2e/treasury.spec.ts --grep 'external renewal'`. The simulated `isOperator` check remains true after a previous receipt’s expiry passes. Both views distinguish the last check from the historical UTC time. An inactive check clears the receipt time. The test sends no transactions.

### UI sweep, 18 Dec 2026 (simulated, outside the suite)

A separate scripted Chrome sweep against the production build, with the same kind of mocks (synthetic data, no signing), checked 96 route × viewport combinations: 12 routes plus `/playground#demo` at 375×812, 390×844, 768×1024, 1366×768, 1440×900 and 1920×1080 while disconnected, and six connected views (employees, new payroll, history, decrypted payroll detail, decrypted treasury, decrypted payslip) at 375, 768 and 1440. Final result: 0 horizontal overflow, h1 on every page, landing and `#demo` primary actions in the first screen at every size, 0 console or page errors, 0 text under 12px, 0 measured controls under 44px (inline links excluded), visible focus on the first Tab. It also ran the keyboard-only judge path (landing → Try the demo → Shortfall → Add 25.00 and retry → See testnet evidence) at 1440 and 390, a 200% zoom simulation (half-sized CSS viewports with device scale factor 2), reduced motion, all network aborted, and 2.5s RPC delays. An automated click-through of that path takes under one second; this is a lower bound for the interface, **not** a measurement of how long a person needs. Not covered: real MetaMask, VoiceOver, native print/PDF, physical devices, and the human 20-second / 60-second study in the UI plan.

---

## 5. Live Read-Only BSC Testnet 97 Checks (Zero Writes)

1. **Public replay scripts** (verified at block `148958987`, zero writes):
   - `node web/scripts/check-network.mjs`
   - `node web/scripts/check-batch.mjs`
   - `node web/scripts/check-payroll.mjs $(node -p "Object.values(require('./deployments/97.json').transactions).join(' ')")`
   - `node web/scripts/check-transfer.mjs 0x64d278c7aff30bc080afd115f3ee198af1ed7ed61ddc9d89882e34bead8a14d3 0x5b6C894182bD49138f3fBB7eAE796d83e86E48ec 0x9829C37967C42DFdC022402d889B2bdAFA099dfF`
2. **Historical live Chrome 24/24 route × viewport sweep** covered 8 selected routes (`/`, `/docs`, `/app`, `/connect`, `/playground`, `/fund.html`, `/employee`, `/app/treasury`) verified at `390px`, `768px`, and `1440px` against live BSC Testnet 97 RPC with zero console/page errors, zero horizontal overflow, and empty storage.
3. **Signed Chrome rehearsal replay** uses `node web/scripts/check-ui.mjs` from the repository root. It checks the five `202701` transactions and expects the recorded employer’s operator to be inactive. It cannot recover private payment amounts.
4. **Earlier static privacy & hygiene check** found zero `localStorage`, zero `console.*`, zero `innerHTML`/`dangerouslySetInnerHTML`/`eval`, zero private keys or mainnet write targets in `web/src/` and `contracts/src/`.
