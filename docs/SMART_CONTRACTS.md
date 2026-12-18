# Smart Contract Specification — VeilPay

## 1. Deployed Registry (BSC Testnet · Chain 97)

| Contract | Address | Start Block | Runtime Hash (Local Check) | Status |
|---|---|---:|---|---|
| `VeilPayrollBatch` | `0x3147d666a3A0c8D012FF313fb2Ae29F1b4c77406` | `148938552` | `0x81e83ff5…034454a5` ([`deployments/97-batch.json`](../deployments/97-batch.json)) | Active primary payroll contract |
| `VeilPayroll` | `0xca014197cbC3A30f9f3ac126163b0E9d56511fC7` | `148934177` | `0xd15cffd3…852c1581` ([`deployments/97.json`](../deployments/97.json)) | Phase 0 single-recipient prototype |
| `cUSDCMock` | `0xbD875FBC6048461f703691793049Da082CeF9e78` | Pre-deployed | Zama ERC-7984 proxy (impl `0xc220…6795`) | Confidential token (6 decimals) |
| `USDCMock` | `0xF468c93b4F9c5Fc72698d0674B7C5c61ceD124DC` | Pre-deployed | Zama test ERC-20 | Underlying token (6 decimals, 1:1) |

> Runtime bytecode hashes are verified locally via `web/scripts/check-batch.mjs` and `web/scripts/check-payroll.mjs` against `contracts/out/` artifacts (not BscScan source verification).

---

## 2. `VeilPayrollBatch.sol` Specification

**Compiler & Inheritance:** Solidity `0.8.27` (`evm_version = "cancun"`, optimizer 800 runs), inheriting `ZamaBscConfig` (`@fhevm/solidity` `0.14.9`) and `ReentrancyGuardTransient` (`@openzeppelin/contracts` `5.6.1`), targeting `IERC7984` (`@openzeppelin/confidential-contracts` `0.5.3`).

### Constants & Network Guard
- `BSC_TESTNET_CUSDC = 0xbD875FBC6048461f703691793049Da082CeF9e78`
- `MAX_RECIPIENTS = 3`
- Constructor reverts with `InvalidNetworkOrToken()` unless `block.chainid == 31337` (local Forge) or (`block.chainid == 97` and `token_ == BSC_TESTNET_CUSDC`), and `address(token_).code.length > 0`.

### Data Structures
```solidity
struct Entry {
    euint64 salary;
    euint64 paid;
}

struct EncryptedSummary {
    euint64 budget;
    euint128 totalSalary;
    euint128 totalPaid;
    ebool budgetValid;
}

struct Run {
    address[] recipients;
    bool settlementStarted;
    ebool allPositive;
    EncryptedSummary summary;
    mapping(address recipient => Entry) entries;
}
```
State mappings:
- `runs[employer][period]` — One run per `(employer, YYYYMM)` pair.
- `usedInputs[bytes32]` — Permanent single-use registry of external encrypted input handles.

### External Write Functions (all `nonReentrant`)

1. **`createRun(uint32 period, address[] recipients, externalEuint64[] salaries, externalEuint64 budget, bytes proof)`**
   - Validates `YYYYMM` (`100001..999912`, month `01..12`), non-duplicate run, `1..3` unique valid recipients (non-zero, not `msg.sender`, not `address(this)`, not `address(token)`), equal array lengths, and non-empty proof.
   - Imports fresh external handles (`_input` rejects reused handles with `ReusedInput()`), initializes unique per-entry zero `paid = FHE.sub(salary, salary)`, accumulates `totalSalary` in `euint128`, computes `allPositive = AND(salary_i > 0)`, sets `budgetValid = AND(allPositive, totalSalary <= budget)`, and grants ACL to `address(this)` + `msg.sender` only.
   - Emits `RunCreated(msg.sender, period)`.

2. **`updateDraft(uint32 period, address[] recipients, externalEuint64[] salaries, externalEuint64 budget, bytes proof)`**
   - Requires existing caller-owned run (`MissingRun()`) and `!run.settlementStarted` (`RunLocked()`).
   - Deletes previous draft entries and writes fresh encrypted inputs. Removed recipients never received ACL grants.
   - Emits `DraftUpdated(msg.sender, period)`.

3. **`increaseBudget(uint32 period, externalEuint64 proposedBudget, bytes proof)`**
   - Accepts an **absolute encrypted ceiling** (not a delta) and updates `budget = FHE.max(existingBudget, proposedBudget)`.
   - Recomputes `budgetValid = FHE.and(run.allPositive, FHE.le(run.summary.totalSalary, budget))`. Safe to call before or after settlement locks (if blocked only by an insufficient budget, raising the ceiling enables subsequent `settle()` retries; if blocked by a zero salary, `allPositive` remains `false`).
   - Emits `BudgetSubmitted(msg.sender, period)`.

4. **`settle(uint32 period, address[] recipients) returns (euint64[] actuals)`**
   - Validates caller-owned run and a non-empty, duplicate-free subset (`1..3`) of existing roster recipients.
   - On the first non-reverting call (`!run.settlementStarted`), locks the run (`settlementStarted = true`), grants each roster recipient immutable `FHE.allow` on their own `entry.salary` and `entry.paid`, and emits `EntryLocked(msg.sender, period, recipient)` for every roster member.
   - For each requested recipient in order:
     - `requested = FHE.select(run.summary.budgetValid, FHE.sub(entry.salary, entry.paid), FHE.asEuint64(0))`
     - `FHE.allowTransient(requested, address(token))`
     - `actual = token.confidentialTransferFrom(msg.sender, recipient, requested)`
     - Grants `actual` and updated `entry.paid = FHE.add(entry.paid, actual)` to `address(this)`, `msg.sender`, and `recipient`.
     - Accumulates `totalPaid = FHE.add(totalPaid, actual)` (employer-only ACL).
     - Emits `SettlementAttempted(msg.sender, period, recipient, actual)`.
   - A revert anywhere in the loop (e.g., expired/missing operator grant) atomically rolls back all transfers, state updates, and ACL grants in that call.

### External View Functions
- `getRun(address employer, uint32 period) -> (address[] recipients, bool settlementStarted)`
- `getEntry(address employer, uint32 period, address recipient) -> Entry`
- `getEncryptedSummary(address employer, uint32 period) -> EncryptedSummary`

### Custom Errors
`InvalidNetworkOrToken`, `InvalidPeriod`, `DuplicateRun`, `MissingRun`, `RunLocked`, `InvalidBatchSize`, `LengthMismatch`, `InvalidRecipient`, `DuplicateRecipient`, `MissingProof`, `ReusedInput`.

---

## 3. Core Invariants

Assuming the trusted ERC-7984 token (`cUSDCMock`) returns `actual <= requested` and grants transient access to `actual`:
1. **No Overpayment**: For every recipient $i$, $\text{paid}_i \le \text{salary}_i$ across arbitrarily many retries (`testFuzzRetriesNeverExceedObligations`).
2. **Budget Ceiling Enforcement**: $\text{totalPaid} = \sum \text{paid}_i \le \text{approvedBudget}$ whenever `budgetValid == true`; $\text{totalPaid} = 0$ whenever `budgetValid == false`.
3. **Overflow Safety**: `totalSalary` and `totalPaid` are widened to `euint128`, preventing `uint64` wraparound even if individual salaries are near `type(uint64).max` (`testWidenBeforeAddingBeyondUint64`).
4. **Strict Zero-Salary Rejection**: Any zero salary sets `allPositive = false`, keeping `budgetValid = false` permanently once locked (`testZeroSalaryBlocksWholeRunEvenAfterBudgetIncrease`).
5. **Handle Uniqueness**: No external encrypted handle can be reused across recipients, budgets, or runs (`testNeverShareAnInputAcrossEmployeesBudgetOrPeriods`).

---

## 4. Gas Profile (BSC Testnet 97)

| Operation | Live / Measured Gas (Chain 97) | Source |
|---|---:|---|
| `deploy` (`VeilPayrollBatch`) | `1,813,201` | Live tx `0xa255…5f1b` (block `148938552`) |
| `createRun` (1 / 2 / 3 recipients, browser `estimateGas`) | `~1,067,713` / `~1,388,221` / `~1,710,096` | Browser real-SDK benchmark (non-broadcast) |
| `createRun` (3 recipients, live) | `1,695,489` | Live tx `0xb72c…88f1` (block `148938614`) |
| `increaseBudget` (live) | `469,069` | Live tx `0x891e…fcfa` (block `148938674`) |
| `setOperator` grant / revoke (live) | `51,210` / `29,262` | Live txs `0x8e67…b902` / `0x2959…ab74` |
| `settle` (1 / 2 simulated; 3 recipients live) | `932,865` / `1,493,765` / `2,037,657` | Phase 1 simulations & live tx `0xcfd3…01a5` |
| `settle` retry (3 recipients, 0 delta, live) | `1,782,721` | Live tx `0xcab8…c1ee` (block `148938768`) |

---

## 5. `VeilPayroll.sol` (Phase 0 Prototype)

Preserved at `0xca014197cbC3A30f9f3ac126163b0E9d56511fC7` for historical Phase 0 verification (`pay(period, recipient, salary, proof)`, `retry(period, recipient)`, `getEntry(employer, period, recipient)`). It does not include group budgets or multi-recipient batching; all production UI payroll workflows target `VeilPayrollBatch`.
