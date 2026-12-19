# Changelog

All notable milestones for the VeilPay BSC Testnet (chain 97) hackathon build.

## V2 · 2026-12-19

- Isolated each employer-month in a dedicated vault funded by direct transfer, with no treasury operator grant.
- Added encrypted monthly budgets, grouped settlement, top-ups, retry, payslip lookup and surplus recovery at `/app/vault`.
- Verified ten recipients on BSC Testnet and simulated up to 100 locally. See [gas and test evidence](docs/V2_VALIDATION.md).
- Preserved the original V1 contracts, links and workflow.

## [0.1.0-rc.1] — 2026-12-17

### Phase 0 — Technical Validation & Single-Recipient Prototype
- Verified Zama FHEVM & ERC-7984 `cUSDCMock` (`0xbD87…9e78`) / `USDCMock` (`0xf468…24dc`) on BSC Testnet (chain 97).
- Executed live BSC Testnet direct confidential transfer (`0x64d2…14d3`, block `148932991`) with recipient decryption and observer Zama `NotEntitledError` ACL verification.
- Built, tested (10 Forge unit/fuzz tests), and deployed single-recipient `VeilPayroll` (`0xca01…1fC7`, block `148934177`) with live pay, zero-delta retry, ACL verification, and operator revocation.
- Added standalone browser ERC-7984 transfer lab (`/playground`), test-token helper (`/fund.html`), and public read-only replay scripts (`web/scripts/check-*.mjs`).

### Phase 1 — `VeilPayrollBatch` Smart Contract Core
- Implemented `VeilPayrollBatch.sol` supporting 1–3 recipients per employer and `YYYYMM` period, single-use input guards, `euint128` overflow-safe Encrypted Budget Guard, draft updates prior to lock, monotonic `increaseBudget`, subset settlement/retry protection, and strict per-recipient ACL isolation.
- Added 15 Forge unit & fuzz tests (`VeilPayrollBatchTest`) covering `SC-01..SC-15` invariants with **100.00% coverage** across lines, statements, branches, and functions.
- Deployed `VeilPayrollBatch` (`0x3147…7406`, block `148938552`) on BSC Testnet 97 and verified all 7 lifecycle transactions plus 16-handle multi-role ACL matrix (`deployments/97-batch.json`).

### Phase 2 — Design System, Landing Page & Public Dashboard
- Built VeilPay visual identity (`/veil.svg`), responsive typography/layout (`site.css`), landing page (`/`), dedicated BSC Testnet wallet connect guard (`/connect`), and public recorded-run Dashboard (`/app`) comparing on-chain receipts and token events without requiring a wallet.

### Phase 3 — Full Payroll Suite (Employer, Employee Portal, Treasury)
- **Employer Workflow (`/app/employees`, `/app/payroll/new`, `/app/payroll`, `/app/payroll/:id`)**: In-memory roster & CSV template download/import, client-side Zama SDK encryption, block-paged run history, direct period lookup, decryption & verification, draft editing, budget increase, 10-minute operator grant, subset settlement/retry, revocation, and fail-closed `sessionStorage` tx recovery.
- **Employee Portal (`/employee`)**: Block-paged `EntryLocked` discovery, direct employer+month lookup, own-entry-only decryption (`salary`, `paid`), privacy wipe on wallet/network/bfcache change, and print/PDF payslip view.
- **Treasury (`/app/treasury`)**: Single-block pinned `tBNB` gas balance, unwrapped `USDCMock`, encrypted `cUSDCMock` handle decryption, live `VeilPayrollBatch` operator status & revoke flow, and funding/explorer links.
- Benchmarked real browser `@zama-fhe/sdk` WASM encryption + live chain-97 `eth_estimateGas` across 1–3 recipients (20.6s cold / 8.9–9.4s warm; ~1.07M–1.71M gas).

### Phase 4 — Differentiators, Visualizations & In-App Documentation
- **Three-Role Privacy Playground (`/playground`)**: Live block-pinned BSC Testnet 97 comparison of Employer, Employee A/B/C, and Public Observer views with real wallet-bound ACL decryption/denial probing, interactive synthetic Encrypted Budget Guard walkthrough (`99 < 100`, shortfall `75 + 25`, safe retry), and preserved standalone ERC-7984 Direct Transfer Lab.
- **Budget Guard Visualization, Onboarding & In-App Docs**: BigInt-safe Encrypted Budget Guard progress bar on decrypted `/app/payroll/:id`, role-based Dashboard onboarding, public `/docs` page (architecture, ACL matrix, contract registry, walkthrough, honest disclosures), and keyboard skip-to-content accessibility.

### Phase 5 — Comprehensive QA, Security/Privacy Audit & Hardening
- Passed 6 rounds of independent read-only security & QA review.
- Hardened wallet/chain switch recovery (EIP-1193 `4902` `addChain`, live `getChainId()` manual-switch recovery), fail-closed `readSubmissionStrict` storage handling, `replacementGuard` hash validation, `readTransfer` receipt/chain checks, post-relayer `verifyWallet()` and decrypted integer bounds, untrusted PublicNode event validation, and `@media print` confidential isolation.
- Verified 25/25 Forge tests (100% `VeilPayrollBatch.sol` coverage), 62/62 Vitest unit tests, 61/61 Playwright Chrome E2E tests, and 24/24 live read-only BSC Testnet 97 route × viewport checks.

### Phase 6 — Release Candidate Packaging
- Refreshed English `README.md`, added `LICENSE` (MIT), `SECURITY.md`, `CHANGELOG.md`, GitHub Actions CI (`contracts-ci.yml`, `frontend-ci.yml`), technical docs (`docs/PRD.md`, `docs/ARCHITECTURE.md`, `docs/PRIVACY_MODEL.md`, `docs/SMART_CONTRACTS.md`, `docs/TEST_PLAN.md`), and static host SPA rewrite configs (`web/public/_redirects`, `web/vercel.json`).
