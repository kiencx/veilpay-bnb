# Product Requirements Document (PRD) — VeilPay

## 1. Overview & Problem Statement

Web3 teams, DAOs, and startups paying contributors on public EVM blockchains face an inherent confidentiality failure: every ERC-20 transfer exposes individual compensation, pay gaps, headcount burn, and treasury runway to coworkers, competitors, and any block-explorer user.

**VeilPay** is a confidential payroll and treasury prototype for **BNB Smart Chain Testnet (chain 97)** powered by **Zama FHEVM** and **OpenZeppelin ERC-7984 (`cUSDCMock`)**. It keeps salaries, budgets, payroll totals, cumulative paid amounts, and budget-limit checks encrypted on-chain while giving each role verifiable cryptographic access strictly to the values they are entitled to see.

> **Scope notice:** VeilPay is an unaudited hackathon prototype using BSC Testnet (chain 97) and disposable test assets only. Brand name **VeilPay** is provisional.

## 2. Target Roles & User Journeys

| Role | Primary Goals | Routes |
|---|---|---|
| **Employer / Finance Operator** | Manage an in-memory employee roster (manual or CSV), create encrypted monthly payroll runs (`YYYYMM`, 1–3 recipients), validate the Encrypted Budget Guard, approve a short-lived operator grant, settle or safely retry unpaid remainders, revoke operator access, and monitor treasury balances. | `/app`, `/app/employees`, `/app/payroll/new`, `/app/payroll`, `/app/payroll/:id`, `/app/treasury`, `/fund.html` |
| **Employee / Contributor** | Discover locked payroll entries, decrypt strictly their own salary and cumulative paid amount, verify settlement receipts on BscScan, and print/save a private PDF payslip—without ever seeing coworkers' salaries or company totals. | `/employee` |
| **Public Observer / Judge / Auditor** | Inspect public receipts, contract addresses, gas usage, and opaque ciphertext handles without connecting a wallet; compare Employer, Employee, and Public Observer perspectives side-by-side; and test real on-chain ACL denial (`NotEntitledError`) with any unauthorized wallet. | `/`, `/app`, `/docs`, `/playground` |

## 3. Functional Requirements

### P0 — Core Confidential Payroll (Implemented & Verified)
1. **Batch Payroll Creation & Draft Editing**: Support 1–3 distinct recipients per `(employer, YYYYMM)` run, strictly positive `uint64` salaries (6 decimals), and a confidential budget cap packed in one zero-knowledge input proof (`createRun`, `updateDraft` before lock).
2. **Encrypted Budget Guard**: Compute `totalSalary` in `euint128` (no `uint64` overflow), enforce all salaries `> 0`, and evaluate `budgetValid = FHE.and(allPositive, FHE.le(totalSalary, budget))` on-chain without revealing numbers. Allow monotonic `increaseBudget` using `FHE.max`.
3. **Retry-Protected Settlement**: Request only encrypted `remaining = salary - paid` gated by `budgetValid`, accumulate actual amounts returned by `cUSDCMock.confidentialTransferFrom`, lock the roster on first non-reverting `settle`, and guarantee retries never overpay.
4. **Scoped Operator Lifecycle**: Require an explicit time-boxed (10-minute) ERC-7984 operator grant prior to settlement and provide immediate revocation from both Run Detail and Treasury.
5. **Employee Portal**: Discover locked runs via block-paged `EntryLocked` logs or direct `(employer, YYYYMM)` lookup, decrypt strictly own `salary`/`paid`, and support print/PDF payslip output.
6. **Treasury Management**: Display block-pinned `tBNB`, public `USDCMock`, encrypted `cUSDCMock` balance handle with wallet-bound decryption, live `VeilPayrollBatch` operator status, revoke flow, and funding links.
7. **Fail-Closed Wallet & Transaction Recovery**: Enforce BSC Testnet (chain 97), support EIP-1193 `4902` chain addition and manual chain-switch recovery, track only public pending tx markers in `sessionStorage`, and wipe plaintext immediately on wallet/chain change, disconnect, workspace exit, or `pagehide` (bfcache). Employer pages share in-memory drafts and verified payroll data until the session ends.

### P1 — Differentiators & Judge Experience (Implemented & Verified)
1. **Three-Role Privacy Playground (`/playground`)**: Live BSC Testnet 97 read of the recorded December 2026 run across Employer, Employee A/B/C, and Public Observer tabs with real Zama ACL decryption/denial testing, plus an interactive synthetic Encrypted Budget Guard & Safe Retry explainer (`99 < 100`, shortfall `75 + 25`).
2. **Standalone Direct ERC-7984 Transfer Lab**: Preserved on `/playground` (paired with `/fund.html`) and explicitly contrasted against retry-protected `VeilPayrollBatch`.
3. **Budget Guard Visualization & In-App Docs**: BigInt-safe progress visualization on decrypted `/app/payroll/:id`, role-based Dashboard onboarding, public `/docs` page, and keyboard skip-to-content accessibility.

### Non-Goals (Explicitly Out of Scope for Testnet Prototype)
- BSC Mainnet (chain 56) deployment or real financial assets.
- Wallet anonymity / stealth addresses / mixing (addresses, periods, batch sizes, and handles remain public).
- Batches larger than 3 recipients per `(employer, YYYYMM)` transaction (bounded intentionally for FHE gas limits; multi-batch sharding is future work).
- Backend database or custodial key management (all names/CSV data stay strictly in browser memory).
- External third-party security audit (not yet performed).

## 4. Acceptance & Quality Criteria

- **Smart Contracts**: 100% pass across `SC-01..SC-15` invariants and fuzz suites; 100% line/statement/branch/function coverage on `VeilPayrollBatch.sol`; live BSC Testnet 97 deployment with verified 7-tx lifecycle and 16-handle multi-role ACL matrix.
- **Frontend**: Zero ESLint/TypeScript errors, full Vitest unit coverage, full Playwright Chrome E2E suite across desktop/tablet/mobile (`1440`, `768`, `390` px), zero horizontal overflow, zero `localStorage` usage, zero console/storage plaintext leaks, and independent read-only review passing every phase.
