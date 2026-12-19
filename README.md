# VeilPay — Confidential Payroll & Treasury on BNB Chain

> **Pay your team. Keep salaries private.**
> Confidential ERC-7984 payroll powered by Zama FHEVM on **BNB Smart Chain Testnet (chain 97)**.

> **Testnet Prototype Notice:** VeilPay is an unaudited BNB Chain Privacy Hackathon prototype built for **BSC Testnet (chain 97)** using disposable test assets only. Do not send mainnet funds or import real treasury wallets. The brand name **VeilPay** is provisional pending public trademark review.

---

## V2 · Monthly vaults

Open [Monthly vault](https://veilpay-bnb.vercel.app/app/vault) to try V2 on BSC Testnet 97. The recorded video and the original batch workflow documented below remain available as V1. See the [design](docs/V2_DESIGN.md), [testnet measurements](docs/V2_VALIDATION.md) and [deployment manifest](deployments/97-vault.json). Run `node web/scripts/check-vault.mjs` with web dependencies installed to replay public receipts. Decryption requires the appropriate test wallet.

V2 uses one vault per employer and month. Fund it directly without granting a treasury operator. Existing V1 permissions remain independent. Ten recipients were tested on chain in groups of three, three, three and one. Larger sizes up to 100 were simulated locally. This isolation adds setup costs and signatures. Do not pay the same roster in both versions.

### Verify the result

Start with the recorded 10-person run on the vault page. A short budget blocked all four groups. After a cap increase, seven recipients were paid. A top-up covered the final three and retrying all ten paid zero extra. The transaction links show public execution. Private reconciliation used authorized test wallets.

To try a fresh period, connect a disposable test wallet, load an unused month, create a vault and import synthetic CSV rows. Review the decrypted roster before sealing. Fund with test cUSDCMock, settle each group and decrypt again. Check every remaining obligation before permanently closing, then sweep the surplus. Employees use the same page with the employer address and month.

## Why VeilPay?

Paying a team on a public EVM chain exposes every employee's salary, every payroll total, and company burn rate to coworkers, competitors, and anyone with a block explorer.

VeilPay keeps individual salaries, approved payroll budgets, cumulative paid amounts, and budget-guard checks **encrypted on-chain** using Zama's Fully Homomorphic Encryption (`@fhevm/solidity`) and OpenZeppelin's Confidential Token standard (`ERC-7984`, `cUSDCMock`), while allowing employers and employees to verify real on-chain settlement through wallet-scoped decryption.

### Key Capabilities

- **Encrypted Batch Payroll (`VeilPayrollBatch`)**: Create, amend (while unlocked), and settle confidential payroll runs for **1–3 recipients per employer and month (`YYYYMM`)** in a single client-side encrypted proof.
- **Encrypted Budget Guard**: Widens encrypted `euint64` salaries to `euint128` to prevent overflow, verifies every salary is strictly positive, and computes `budgetValid = FHE.and(allPositive, FHE.le(totalSalary, budget))` homomorphically on-chain. If the batch exceeds the encrypted budget (or contains a zero salary), settlement requests `0` tokens without leaking amounts.
- **Retry-Protected Settlement**: Tracks cumulative encrypted `paid` per recipient and requests only `remaining = FHE.sub(salary, paid)` on settlement or retry. Underfunded runs can be topped up and safely retried without double-paying already settled employees.
- **Role-Scoped Confidentiality (ACL)**:
  - **Employer**: Decrypts all salaries, encrypted budget, totals, `budgetValid`, and cumulative payments for their own runs.
  - **Employee**: Once settlement locks the run, decrypts **only their own** `salary`, `paid`, and settlement attempts—never coworkers' salaries or employer totals.
  - **Public Observer**: Can audit public receipts, gas, addresses, and ciphertext handles on BscScan, and receives an explicit Zama ACL denial (`NotEntitledError`) when attempting decryption.
- **Standalone Comparison Lab**: Preserves a direct ERC-7984 transfer lab (`/playground`) and test-token mint/wrap helper (`/fund.html`) alongside the three-role Privacy Playground so judges can inspect both retry-protected payroll and raw ERC-7984 transfers.

---

## Architecture Overview

```mermaid
flowchart LR
  Browser["Browser (React + viem + @zama-fhe/sdk WASM)"]
  Relayer["Zama Relayer / Coprocessor"]
  Batch["VeilPayrollBatch (BSC Testnet 97)"]
  Token["cUSDCMock (ERC-7984 Wrapper)"]
  ACL["Zama FHEVM ACL"]

  Browser -- "1. Encrypt salaries & budget (1 ZK input proof)" --> Relayer
  Relayer -- "handles + proof" --> Browser
  Browser -- "2. createRun / updateDraft / increaseBudget" --> Batch
  Browser -- "3. setOperator(batch, 10m)" --> Token
  Browser -- "4. settle(period, subset)" --> Batch
  Batch -- "5. FHE Budget Guard + confidentialTransferFrom(remaining)" --> Token
  Batch -- "6. Scoped FHE.allow grants (employer / own recipient)" --> ACL
  Browser -- "7. Wallet EIP-712 permit -> userDecrypt" --> Relayer
  Relayer -- "ACL check" --> ACL
```

For full technical details, see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/PRIVACY_MODEL.md`](docs/PRIVACY_MODEL.md), and [`docs/SMART_CONTRACTS.md`](docs/SMART_CONTRACTS.md).

---

## Deployed BSC Testnet (Chain 97) Contracts & Live Evidence

> **Verification note:** `VeilPayrollBatch` and `VeilPayroll` are verified locally against expected runtime bytecode hashes recorded in [`deployments/97-batch.json`](deployments/97-batch.json) and [`deployments/97.json`](deployments/97.json) (not BscScan source verification). `cUSDCMock` and `USDCMock` are Zama's pre-deployed BSC Testnet test tokens.

| Contract | Role | Address (BSC Testnet 97) | Start Block |
|---|---|---|---:|
| `VeilPayrollBatch` | Grouped confidential payroll (1–3 recipients, Budget Guard, retry protection) | [`0x3147d666a3A0c8D012FF313fb2Ae29F1b4c77406`](https://testnet.bscscan.com/address/0x3147d666a3A0c8D012FF313fb2Ae29F1b4c77406) | `148938552` |
| `cUSDCMock` | Zama ERC-7984 confidential token wrapper (6 decimals) | [`0xbD875FBC6048461f703691793049Da082CeF9e78`](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78) | Pre-deployed |
| `USDCMock` | Underlying public test ERC-20 (6 decimals, 1:1 wrap rate) | [`0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC`](https://testnet.bscscan.com/address/0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC) | Pre-deployed |
| `VeilPayroll` | Phase 0 single-recipient confidential payroll prototype | [`0xca014197cbC3A30f9f3ac126163b0E9d56511fC7`](https://testnet.bscscan.com/address/0xca014197cbC3A30f9f3ac126163b0E9d56511fC7) | `148934177` |

### Recorded Live `VeilPayrollBatch` Testnet Run (Synthetic December 2026)

All 7 lifecycle transactions were executed on BSC Testnet 97 with disposable wallets and synthetic amounts (`0.40`, `0.35`, `0.25` cUSDCMock; rejected budget `0.99` -> raised to `1.00`; 3-recipient settlement, zero-delta retry, and final operator revocation):

| Stage | Block | Gas Used | Transaction |
|---|---:|---:|---|
| Deploy `VeilPayrollBatch` | `148938552` | `1,813,201` | [`0xa255…5f1b`](https://testnet.bscscan.com/tx/0xa255972859016fbe130d85d053f92c56c274cecbeb42f878a3ee92bddf0c5f1b) |
| Create run (3 recipients, budget `0.99` invalid) | `148938614` | `1,695,489` | [`0xb72c…88f1`](https://testnet.bscscan.com/tx/0xb72ca0158bb355deb43d2d918a9ffe70a7c67c2d8623bba9b04d4c5ccf1f88f1) |
| Increase budget (to `1.00` valid) | `148938674` | `469,069` | [`0x891e…fcfa`](https://testnet.bscscan.com/tx/0x891e0d1b49a824f65e2c35cd3f0d7af32ec210aedec8658a8ac7356e930ffcfa) |
| Grant 10-min operator | `148938709` | `51,210` | [`0x8e67…b902`](https://testnet.bscscan.com/tx/0x8e67545d191fc5a1ac8b5f8c82f1ef066de32628915e0f1a9ef2c7072ac7b902) |
| Settle 3 recipients | `148938727` | `2,037,657` | [`0xcfd3…01a5`](https://testnet.bscscan.com/tx/0xcfd3f8884c323dbf95c04f52faf6b4fb036043257d04f0186c67339576ec01a5) |
| Retry settled run (0 additional moved) | `148938768` | `1,782,721` | [`0xcab8…c1ee`](https://testnet.bscscan.com/tx/0xcab8ad5cc5bdbfe42ac76d7149f9f70e03471f57b15ed1617587651d9848c1ee) |
| Revoke operator | `148938778` | `29,262` | [`0x2959…ab74`](https://testnet.bscscan.com/tx/0x295906a4911e6724ef597ba8d6aec6e252269396d741f33fd07ae8b92ba0ab74) |

The [signed Chrome rehearsal for payroll month `202701`](docs/TESTNET_EVIDENCE.md) settled two employees first, then the third on retry. Public receipts show the recipients and encrypted handles. The employer and employees verified the amounts separately by decryption.

Full live ACL matrix results (16 handles: Employer decrypts all 16; Recipient A decrypts own 4 and receives Zama `NotEntitledError` on 12 unauthorized handles; Observer receives `NotEntitledError` on all 16 handles) and browser SDK 1–3 recipient gas/latency benchmarks are documented in [`docs/TESTNET_EVIDENCE.md`](docs/TESTNET_EVIDENCE.md).

---

## Application Routes

| Route | Purpose | Wallet Required? |
|---|---|---|
| `/` | Landing page, privacy value proposition, and route navigation | No |
| `/app` | Public overview of the recorded December 2026 BSC Testnet run, 3-role onboarding, receipts & ciphertext handles | No |
| `/app/employees` | In-memory employee roster & CSV template download / import (`name,address,salary`; never persisted) | Yes (chain 97) |
| `/app/payroll/new` | Create encrypted batch payroll wizard (1–3 recipients, CSV import, client-side FHE encryption) | Yes (chain 97) |
| `/app/payroll` | Employer payroll run history (block-paged event lookup + direct `YYYY-MM` lookup) | Yes (chain 97) |
| `/app/payroll/:id` | Run detail: decrypt salaries/budget/totals, Paid / Salary progress and separate budget check, edit draft, raise budget, 10-min operator grant, settle/retry, revoke | Yes (chain 97) |
| `/app/treasury` | Live `tBNB` gas balance, unwrapped `USDCMock`, encrypted `cUSDCMock` handle decryption, operator status & revoke | Yes (chain 97) |
| `/employee` | Employee Portal: discover locked payslips, decrypt **only own** salary/paid, print/PDF payslip | Yes (chain 97) |
| `/playground` | No-wallet payroll demo (`#demo`: Budget → Shortfall → Retry, synthetic), recorded-run proof with the three-role Privacy Playground (`#proof`: Employer / Employee / Observer ACL probe), & standalone ERC-7984 Direct Transfer Lab (`#lab`) | Optional (read-only public; wallet for decryption/direct transfer) |
| `/fund.html` | Standalone test-token setup helper (mint `USDCMock`, approve, wrap to `cUSDCMock`) | Yes (chain 97) |
| `/docs` | In-app architecture, ACL privacy matrix, deployed contract registry, and testnet walkthrough | No |
| `/connect` | Dedicated BSC Testnet (chain 97) wallet connection & network-switch guard | Optional |

In Payroll and Treasury, **Check access** reads the current `isOperator` flag. An active status refers to the last check. Any UTC expiry shown comes from the last confirmed grant receipt seen in this tab. Another tab can renew the grant, so the current expiry is unknown. Settlement checks access again before sending. Use **Revoke access** when finished.

---

## Privacy & Metadata Disclosure

VeilPay enforces **confidential amounts, not wallet anonymity**:

- **Encrypted on-chain (ACL-restricted):** individual salaries, approved budgets, total payroll obligations, cumulative paid amounts, per-attempt actual transfer amounts, and the `budgetValid` flag.
- **Public on-chain:** employer and recipient wallet addresses, payroll periods (`YYYYMM`), batch size (1–3), transaction timing, gas usage, public `USDCMock` mint/approve/wrap amounts, and opaque `bytes32` ciphertext handles.
- **Session privacy.** The app keeps amounts in memory. Closing a view hides its results. Employer drafts (including salaries and budget copied by Edit draft) and verified payroll data can remain in memory across employer pages. Leave the workspace or disconnect to end that session. Wallet and network changes and pagehide invalidate it. Recovery uses sessionStorage for public transaction hashes and pending markers only. It cannot coordinate separate tabs. Check wallet activity before retrying.

See [`docs/PRIVACY_MODEL.md`](docs/PRIVACY_MODEL.md) and [`SECURITY.md`](SECURITY.md) for the complete threat model and operational safeguards.

---

## Local Setup & Verification

**Requirements:** Node.js `>= 22.12.0`, npm, and Google Chrome (for Playwright E2E). Foundry (`forge`) is pinned locally inside `contracts/package.json`—no global Solidity toolchain install is needed. No private keys, `.env` secrets, or seed phrases are required.

### 1. Smart Contracts (`contracts/`)

```sh
cd contracts
npm ci
npm run fmt:check
npm run build
npm test -- --offline
```

> `npm run build` compiles Solidity `0.8.27` (downloading `solc` on first run) and outputs artifacts to `contracts/out/`. `npm test -- --offline` runs all 25 Forge unit & fuzz tests (`10 VeilPayroll` + `15 VeilPayrollBatch`) using `@fhevm/forge` local cleartext FHE simulation.

### 2. Frontend (`web/`)

```sh
cd web
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npm run test:e2e -- --workers=3
npm run dev -- --host 127.0.0.1
```

> `npm test` passed **82/82 Vitest tests in 11 files**. `npm run test:e2e -- --workers=3` passed **154/154 Playwright Chrome tests in 9 specs** against the production Vite preview with simulated wallets and RPC fixtures. See the [test plan](docs/TEST_PLAN.md) for viewport coverage and separate live checks.

### 3. Public BSC Testnet Read-Only Replay (Zero Writes)

After running `npm run build` in `contracts/`, run these public checks from the repository root. They verify contracts, bytecode hashes and recorded receipts against BSC Testnet 97. Run them when the recorded employer has no active operator grant, as the checks also read current access.

```sh
node web/scripts/check-network.mjs
node web/scripts/check-batch.mjs
node web/scripts/check-ui.mjs
node web/scripts/check-payroll.mjs $(node -p "Object.values(require('./deployments/97.json').transactions).join(' ')")
node web/scripts/check-transfer.mjs 0x64d278c7aff30bc080afd115f3ee198af1ed7ed61ddc9d89882e34bead8a14d3 0x5b6C894182bD49138f3fBB7eAE796d83e86E48ec 0x9829C37967C42DFdC022402d889B2bdAFA099dfF
```

---

## Production Hosting Notes

`web/` builds two HTML entrypoints (`dist/index.html` for the SPA and `dist/fund.html` for the standalone token funding helper). Production static hosts must fall back client routes (`/app/*`, `/employee`, `/playground`, `/docs`, `/connect`) to `/index.html` while preserving `/fund.html`, `/veil.svg`, and `/assets/*`:

- **Cloudflare Pages / Netlify:** [`web/public/_redirects`](web/public/_redirects) is copied to `dist/_redirects` during `npm run build` and maps explicit SPA routes (`/app`, `/app/*`, `/employee`, `/playground`, `/docs`, `/connect`) to `/index.html` (`200`) without a looping root wildcard (preserving `/fund.html`, `/veil.svg`, and `/assets/*`). For Cloudflare Workers Static Assets, use `not_found_handling: "single-page-application"`.
- **Vercel:** [`web/vercel.json`](web/vercel.json) configures the SPA rewrite while excluding `/fund.html`, `/veil.svg`, and `/assets/*` (set the Vercel project Root Directory to `web`).

---

## Documentation Index

- [`docs/PRD.md`](docs/PRD.md) — Product requirements, user stories, and scope boundaries
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System architecture, data flows, and frontend/contract module map
- [`docs/PRIVACY_MODEL.md`](docs/PRIVACY_MODEL.md) — Role-based ACL matrix, threat boundaries, and client privacy invariants
- [`docs/SMART_CONTRACTS.md`](docs/SMART_CONTRACTS.md) — `VeilPayrollBatch` & `VeilPayroll` specification, invariants, and gas profile
- [`docs/TEST_PLAN.md`](docs/TEST_PLAN.md) — Contract, unit, E2E, and live read-only verification matrix (`SC-01..SC-15`)
- [`docs/TESTNET_EVIDENCE.md`](docs/TESTNET_EVIDENCE.md) — Verified BSC Testnet 97 tx hashes, blocks, ACL logs, and benchmarks
- [`SECURITY.md`](SECURITY.md) — Security policy, unaudited scope, and operational wallet guidance
- [`CHANGELOG.md`](CHANGELOG.md) — Milestone history across Phases 0–6
- [`LICENSE`](LICENSE) — MIT License
