# Phase 1 · grouped payroll acceptance

Run in contracts/ with the pinned local Forge. These are test specifications. Run the public Phase 0 checker separately after rebuilding contracts.

## Fixture

Use synthetic employer E, employees A, B, C and unrelated observer O. The token uses six decimals. Pack a fresh proof for the grouped contract and E. Draft amounts in display units are 40, 35 and 25. Start with 75 tokens and a budget of 99. For separate failure tests start with fresh periods or isolated fixtures.

| Case | Action | Expected result |
|---|---|---|
| Draft | E creates and then amends an unstarted period | Only E can decrypt draft values. Removed recipients retain no draft access. |
| Identity | Another employer uses the same month | Independent state. No access to E's handles. |
| Invalid roster | Empty, duplicate, zero, self, over three entries or unequal lengths | Reject before a transfer. |
| Budget | Request all three with budget 99 | Encrypted sum 100. No movement. Cumulative paid 0. |
| Shortfall | Raise budget to 100, settle A, B and C in order | A and B receive 40 and 35. C remains owed 25 if the token returns zero for insufficient balance. |
| Retry | Add 25, retry C and then the entire roster | C receives 25 exactly once. Paid per row 40,35,25. Total 100. |
| Lock | Try changing a salary after settlement starts | Rejected. Raising the ceiling cannot reset paid amounts. |
| ACL | Request own, peer, observer, budget and total values | Only the intended employee and employer see an employee's amounts. Summaries remain employer-only. |
| Invalid proof | Submit a foreign wallet or contract input | Rejected. |
| Expired grant | Attempt settlement after expiry | No movement or partial state mutation. |
| Boundaries | Sum values exceeding uint64, include an encrypted zero, reduce the budget | No wraparound, invalid amounts blocked, existing ceiling never reduced. |

## Before any future testnet run

Verify grouped contract code separately from the deployed single-recipient prototype. Check actual FHE limits and gas for one, two and three recipients before selecting a batch size. Confirm testnet authorization, remaining balance and expiry. Record receipts, retry behavior, role-specific decryption and final operator revocation. Preserve the Phase 0 evidence. Do not use real payroll data.

## Browser contract adapter regression

1. Use a fresh browser profile and chain 97. With the disposable employer selected, look up 202612 directly. Confirm three recipients, locked roster, and inactive operator. Avoid resubmitting this paid period.
2. Prepare three synthetic recipients and an unused month. Disable signing in the fixture. Verify that the SDK creates four handles and that gas estimation succeeds before the wallet callback. Never treat this as a broadcast.
3. Attempt a second wallet selection while the SDK is encrypting. No request for the original wallet should appear after the selection changes.
4. Compare the loaded fingerprint after modifying an encrypted entry on a fixture. Require a fresh review. Under an expired grant or failed read, do not assume settlement.
5. Validate incomplete CSV lines, quoted names, duplicates, own wallet, token and batch addresses, overflows and zero salary. Salary values and names should disappear after a wallet change or reload.
