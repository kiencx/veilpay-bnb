# System Architecture — VeilPay

## 1. High-Level Topology

VeilPay is a purely client-side web application communicating directly with **BSC Testnet (chain 97)** JSON-RPC endpoints, the user's injected EIP-1193 wallet (e.g., MetaMask), and **Zama's FHEVM relayer / coprocessor**. There is no custom backend server and no off-chain database.

```mermaid
flowchart TB
  subgraph Client["Browser Client (Vite + React 19 + TypeScript)"]
    Entry["entry.ts (Route Switch)"]
    Site["site.tsx & workspace.tsx\n(/, /app/*, /employee, /docs, /connect)"]
    PG["main.tsx & playgroundPanels.tsx\n(/playground)"]
    Fund["fund.html + fund.ts\n(Test Token Mint/Approve/Wrap)"]
    Zama["zama.ts (@zama-fhe/sdk WASM)"]
    Adapters["payrollChain.ts · employeeChain.ts · playgroundBatch.ts · transfer.ts"]
    Wallet["wallet.ts & recovery.ts / payrollRecovery.ts"]
  end

  subgraph Infra["External Services (BSC Testnet 97)"]
    MetaMask["Injected Wallet (EIP-1193)"]
    BscRpc["BSC Testnet RPC\n(bsc-testnet.bnbchain.org)"]
    PublicNode["BSC Testnet PublicNode\n(Block-paged eth_getLogs)"]
    Relayer["Zama FHEVM Relayer\n(Input Proofs & User Decrypt)"]
  end

  subgraph Chain["BSC Testnet Contracts (Chain 97)"]
    Batch["VeilPayrollBatch\n0x3147…7406"]
    Proto["VeilPayroll (Phase 0)\n0xca01…1fC7"]
    CUSDC["cUSDCMock (ERC-7984)\n0xbD87…9e78"]
    USDC["USDCMock (ERC-20)\n0xf468…24dc"]
  end

  Entry --> Site
  Entry --> PG
  Site --> Adapters
  Site --> Wallet
  Site --> Zama
  PG --> Adapters
  PG --> Zama
  Fund --> MetaMask
  Wallet --> MetaMask
  Zama --> Relayer
  Zama --> MetaMask
  Adapters --> BscRpc
  Adapters --> PublicNode
  MetaMask --> Batch
  MetaMask --> CUSDC
  MetaMask --> USDC
  Batch --> CUSDC
  Proto --> CUSDC
```

## 2. Repository & Module Map

### Smart Contracts (`contracts/`)
- `contracts/src/VeilPayrollBatch.sol` — Primary grouped confidential payroll contract (1–3 recipients, Encrypted Budget Guard, draft edits, monotonic `increaseBudget`, subset retries, per-recipient ACL).
- `contracts/src/VeilPayroll.sol` — Phase 0 single-recipient confidential payroll prototype (preserved for historical evidence and replay checks).
- `contracts/test/VeilPayrollBatch.t.sol` & `VeilPayroll.t.sol` — Forge unit & fuzz suites running against `@fhevm/forge` local cleartext FHE simulation.
- `deployments/97-batch.json` & `deployments/97.json` — Deployed BSC Testnet 97 addresses, start blocks, runtime bytecode hashes, and recorded transaction hashes.

### Frontend (`web/src/`)
| Layer | Files | Responsibility |
|---|---|---|
| **Entrypoints & Routing** | `entry.ts`, `payrollRoutes.ts`, `site.tsx`, `workspace.tsx`, `docsPage.tsx` | Splits `/playground` (`main.tsx` + `style.css`) from SPA routes (`site.tsx` + `site.css`), while `fund.html` (`fund.ts`) remains an independent Vite build entry. |
| **Wallet & Recovery Guards** | `wallet.ts`, `recovery.ts`, `payrollRecovery.ts` | Chain-97 enforcement, EIP-1193 `4902` `addChain` + live `getChainId()` manual switch recovery, `pagehide`/`pageshow` bfcache handling, fail-closed `readSubmissionStrict`, and `replacementGuard` speed-up tracking. |
| **Zama FHEVM Integration** | `zama.ts` | Lazy-loaded `@zama-fhe/sdk` WASM client (`createWalletContext`, `createSession` with `balance`, `send`, `decrypt`, `decryptBatchHandles`), EIP-712 user-decrypt permits, post-relayer `verifyWallet()`, and `NotEntitledError` preservation. Batch encryption calls `sdk.encrypt` from `payrollChain.ts`. |
| **Employer Payroll & Treasury** | `payroll.tsx`, `payrollEditor.tsx`, `payrollRuns.tsx`, `payrollForm.ts`, `payrollChain.ts`, `payrollTypes.ts`, `treasury.tsx`, `batch.ts` | In-memory roster & CSV parser/validator, BigInt `budgetMetrics()`, block-pinned `PublicRun`/`TreasurySnapshot` reads, PublicNode paged `RunCreated` logs, operator grant/revoke, settle/retry, and `<Review>` confirmation modal. |
| **Employee Portal** | `employee.tsx`, `employeeChain.ts` | Block-paged `EntryLocked` discovery (validating untrusted employer/period args), own-entry-only decryption, privacy wipe on wallet/bfcache/navigation, and print/PDF payslip styling (`employee.css`). |
| **Privacy Playground & Direct Lab** | `main.tsx`, `playgroundBatch.ts`, `playgroundPanels.tsx`, `transfer.ts`, `record.ts` | Live block-pinned read of recorded December 2026 `VeilPayrollBatch` run across Employer/Employee/Observer tabs, interactive synthetic Budget Guard explainer, and standalone ERC-7984 direct transfer + receipt inspector. |

### Public Read-Only Verification Scripts (`web/scripts/`)
- `check-network.mjs` — Checks chain 97, `cUSDCMock` decimals/rate/selectors, and `USDCMock` `mint` `eth_call` simulation (`broadcast: false`).
- `check-batch.mjs` — Verifies `VeilPayrollBatch` runtime bytecode hash and all 7 recorded Phase 1 receipts/events.
- `check-payroll.mjs` — Verifies `VeilPayroll` Phase 0 runtime bytecode hash and 5 recorded receipts.
- `check-transfer.mjs` — Verifies the Phase 0 direct `ConfidentialTransfer` receipt and handle.

## 3. Core Data Flows

### 3.1 Encrypted Run Creation (`createRun`)
1. Employer enters or imports up to 3 rows (`name,address,salary`) and a budget ceiling in `/app/payroll/new`. Employee names stay strictly in React memory (`payrollForm.ts` validates addresses, non-zero positive `uint64` amounts, and `sum <= uint64.max`).
2. `zama.ts` (`createWalletContext`) initializes the WASM SDK, and `payrollChain.ts` (`encrypt`) calls `sdk.encrypt` to pack `[salary_1..n, budget]` into a single external input proof bound to `(VeilPayrollBatch, employerAccount)`.
3. `payrollChain.ts` runs `eth_estimateGas` against live BSC Testnet 97, applies padded gas limits, persists `'awaiting-wallet'` in `sessionStorage` via `payrollRecovery.ts`, and dispatches `createRun` through the user's wallet.
4. Once the wallet returns the submitted tx hash (prior to mining), `sessionStorage` updates from `'awaiting-wallet'` to that tx hash so pending transactions survive reloads, and clears once the mined receipt is verified.

### 3.2 Settlement & Safe Retry (`settle`)
1. Employer opens `/app/payroll/:id`, decrypts the summary, and verifies `budgetValid === true` and decrypted `salary`/`paid` figures.
2. Employer grants a time-boxed **10-minute** ERC-7984 operator approval (`cUSDCMock.setOperator(VeilPayrollBatch, expiry)`).
3. Employer selects outstanding recipients and calls `VeilPayrollBatch.settle(period, subset)`.
4. On-chain, `VeilPayrollBatch` locks the roster on the first non-reverting attempt, grants each recipient immutable ACL access to their own `salary` and `paid` handles, computes `requested = budgetValid ? (salary - paid) : 0`, transfers via `cUSDCMock.confidentialTransferFrom`, and adds `actual` to `entry.paid` and `totalPaid`.
5. Employer re-decrypts to confirm actual payments (handling partial/zero transfers caused by insufficient treasury balance), retries if needed after topping up, and revokes operator access (`setOperator(VeilPayrollBatch, 0)`).

### 3.3 Wallet-Scoped Decryption & Stale-Result Cancellation
1. Every read pins a specific `blockNumber` (`getBlockNumber()` -> single-block calls) and verifies handle distinctness (`new Set(handles).size === handles.length` / `salary !== paid`) plus post-decrypt integer bounds (`uint64`/`uint128`).
2. Before and after any async Zama relayer/EIP-712 call, `verifyWallet()` (`zama.ts`) checks that the wallet context is still `active` and `connected()` and that the provider still reports chain `97` and the exact same account.
3. Any `accountsChanged`, `chainChanged`, `disconnect`, workspace exit, or `pagehide` clears decrypted React state (using `flushSync` on `pagehide`), closes the active SDK context, and discards late responses via `active`/`mounted` unmount guards on `/app/*` and `/employee` (`wallet.ts`, `payroll.tsx`, `employee.tsx`, `treasury.tsx`) and a `generation` ref ticket on `/playground` (`main.tsx`). Navigation within the employer workspace keeps its SDK, verified payroll data and draft in memory. Treasury decryption uses a separate SDK context per request.

## 4. Build & Hosting Architecture

`web/vite.config.ts` compiles two HTML bundles (`index.html` and `fund.html`). Production static hosting serves `/fund.html`, `/veil.svg`, and `/assets/*` directly while rewriting SPA routes (`/app/*`, `/employee`, `/playground`, `/docs`, `/connect`) to `/index.html`:
- Cloudflare Pages / Netlify: [`web/public/_redirects`](../web/public/_redirects) -> copied to `dist/_redirects`, mapping explicit SPA routes (`/app`, `/app/*`, `/employee`, `/playground`, `/docs`, `/connect`) to `/index.html` (`200`) without a looping wildcard (Cloudflare Workers Static Assets uses `not_found_handling: "single-page-application"`).
- Vercel: [`web/vercel.json`](../web/vercel.json) -> regex rewrite excluding `index.html`, `fund.html`, `assets/`, and `veil.svg`.
