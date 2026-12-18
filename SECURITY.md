# Security Policy

## Scope & Prototype Status

VeilPay is an **experimental hackathon prototype** built exclusively for **BNB Smart Chain Testnet (chain ID `97`)** using disposable test assets (`tBNB`, `USDCMock`, `cUSDCMock`).

- **No external audit:** Neither `VeilPayrollBatch.sol`, `VeilPayroll.sol`, nor the `web/` frontend has undergone an external security audit.
- **No mainnet support:** Both contracts enforce `block.chainid == 97` (with canonical BSC Testnet `cUSDCMock` `0xbD875FBC6048461f703691793049Da082CeF9e78`) or local test chain `31337` in their constructors, and the frontend refuses non-97 wallets before signing.
- **Never use real assets:** Do not deploy these contracts on BSC Mainnet (chain `56`), do not fund test accounts with real value, and do not import personal or production treasury keys into the app.

## Security & Privacy Model Summary

### Enforced On-Chain Invariants (`VeilPayrollBatch`)
- **Single-use encrypted inputs (`usedInputs`)**: Prevents cross-run or cross-role replay of encrypted handles because persistent FHEVM ACL grants cannot be revoked.
- **Overflow-safe Encrypted Budget Guard**: Widens `euint64` salaries to `euint128` before summation, enforces strictly positive salaries (`allPositive`), and computes `budgetValid = FHE.and(allPositive, FHE.le(totalSalary, budget))`.
- **Bounded retries**: Every settlement attempt computes `remaining = FHE.sub(entry.salary, entry.paid)` and requests `FHE.select(budgetValid, remaining, 0)`, accumulating the actual transferred ciphertext returned by `cUSDCMock.confidentialTransferFrom`.
- **Strict ACL isolation**: Draft handles are employer-only. Recipient access (`salary`, `paid`, `actual`) is granted only when `settle()` locks the roster, scoped strictly to each recipient's own entry. Summaries (`budget`, `totalSalary`, `totalPaid`, `budgetValid`) remain employer-only.
- **Reentrancy protection**: All state-mutating functions use OpenZeppelin `ReentrancyGuardTransient`.

### Frontend Security & Privacy Invariants (`web/`)
- **Zero persistent plaintext**: Never writes decrypted salaries, budgets, balances, or employee names to `localStorage`, `sessionStorage`, URL query parameters, or browser console logs.
- **Fail-closed transaction recovery**: `sessionStorage` stores only public transaction hashes or an `'awaiting-wallet'` marker under `veilpay.97.*` keys, and fails closed if storage becomes unavailable.
- **Session privacy.** The app keeps amounts in memory. Closing a view hides its results. Employer drafts (including salaries and budget copied by Edit draft) and verified payroll data can remain in memory across employer pages. Leave the workspace or disconnect to end that session. Wallet and network changes and pagehide invalidate it. Recovery uses sessionStorage for public transaction hashes and pending markers only. It cannot coordinate separate tabs. Check wallet activity before retrying.
- **Operator safety**: Employer UI grants a time-boxed **10-minute** ERC-7984 operator approval (note: ERC-7984 `setOperator` is a full-balance operator permission, not an amount cap) and prompts explicit revocation (`setOperator(batch, 0)`) after settlement.
- **Untrusted RPC & wallet validation**: Validates chain IDs, receipt hashes, non-zero block numbers, handle uniqueness, `uint64`/`uint128` decrypted bounds, and event log structure before updating UI state.

### Known Limitations & Metadata Disclosures
- **Amounts are confidential; metadata is public.** Employer/recipient addresses, payroll month (`YYYYMM`), batch size (1–3), gas usage, tx timing, public `USDCMock` mint/wrap amounts, and `bytes32` ciphertext handles are visible on BscScan.
- **Persistent FHEVM ACL grants cannot be revoked.** Once `settle()` locks a run, each roster recipient retains permanent read access to their own locked entry handles.
- **Zero-salary permanent lock.** If a run containing an encrypted zero salary is locked by a non-reverting `settle()`, `allPositive` remains false permanently. Always decrypt and verify `budgetValid === true` before settling.
- **Direct Transfer Lab (`/playground`) has no duplicate protection.** Unlike `VeilPayrollBatch`, the standalone ERC-7984 transfer lab sends directly to `cUSDCMock` without on-chain retry tracking.

## Reporting a Vulnerability

If you discover a security or privacy issue in the smart contracts, FHE ACL logic, or frontend:

1. **Do not** test against mainnet or non-disposable accounts.
2. Open a private security advisory (GitHub Security Advisories) once the repository is published, or contact the project maintainer directly with:
   - Affected file(s), function(s), or route(s).
   - Minimal reproduction steps (Forge test case or Playwright scenario preferred).
   - Potential impact on confidentiality, funds, or ACL boundaries.
3. Please avoid publicly disclosing exploitable details before a fix is prepared.
