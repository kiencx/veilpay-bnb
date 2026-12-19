# V2 design • isolated monthly payroll

The current deployment stays in service. V1 has one run per employer/month and three recipients per run. Selecting a subset does not enlarge it. The token grants operators a time window but cannot restrict their spending to one month or amount. V1 computes a guarded transfer, yet the token itself would permit a broader debit by its operator.

## Architecture decision

Use an immutable registry creating one non-upgradeable vault per employer and month. The employer sends cUSDCMock directly via confidentialTransfer with an input encrypted for the token. Never approve the registry or vault as an operator. An existing V1 approval is independent. The vault transfers only its own tokens. Compared with a common pool with internal limits this costs extra gas per month but isolates funds even if bookkeeping fails. A policy adapter calling transferFrom retains the treasury exposure. Direct payment to a vault does not enforce a deposit cap. Overfunding increases value exposed in that vault. Never trust deposit parameters or receipts as evidence of value received. Use the token's actual encrypted balance. Test token contract-recipient behavior on chain before treating it as proven.

Employer creates a period, appends unique recipients and encrypted salaries in bounded groups, then seals the roster. Maintain a running encrypted widened total and all-positive predicate. No whole-roster loops. Once sealed, validate the whole roster against one encrypted budget. A blocked request transfers zero. Permit correction by encrypted monotone increases only. The employer may cancel an invalid run and recover funds. Define a safe draft correction path without orphaning funds. During settlement use a bounded subset and accumulate actual transfers against salary. Only the employer can close, explicitly forfeiting future settlement, and sweep residual or late funds back to itself. Report unpaid debt on closed payslips. No other beneficiary or privileged admin. Do not grant ACL on draft salary to employees. Release only own finalized entry on first settlement, employer reads their own totals and rows. Observer gets public metadata and opaque handles. No plaintext persistence or private-condition events.

## Gates

1. contracts/src and test • factory and token custody with isolation, zero balance, excess, close, failed transfer, repeat sweep and late funds. Pin chain/token and validate addresses.
2. Monthly append, seal, settle and increase with split batches, duplicate rejection, replay, invalid inputs, fuzz and overflow checks. Keep V1 entrypoints unchanged.
3. Separate testnet 97 manifest, receipts, participant decryption and explicit observer denial. Measure actual gas per stage, latency and signature count for 1/3/5/10, larger if practical. Include deployment separately. Distinguish simulation and estimates from signed results.
4. Separate local browser workflow using existing provider, SDK, RPC and UI patterns. Verify factory and vault, import CSV, review, fund, retry, resume from chain, close, sweep, payslips. Handle rejection, unknown broadcasts, stale accounts and chain changes. Keep V1 available.
5. Run contract npm fmt:check/build/test --offline and web lint/typecheck/test/build/test:e2e. Record real browser coverage separately. No release.

## Baseline

V1 December 2026 three-person settlement used 2,037,657 gas. In period 202701 the first two and third used 1,480,857 and 729,629 gas. Different runs, not a controlled cost comparison. Browser create estimates and signed deployment gas are documented in TESTNET_EVIDENCE.md. The V1 cap of three is an application constraint. It does not establish the chain's FHE limit. Start with three per call and measure.

| State | Who and action | Invariant or disclosure | Cost driver |
| --- | --- | --- | --- |
| Draft | Employer creates vault, appends or resets draft by epoch | One vault per month. No settlement or employee ACL yet. No old draft counted. | One deployment plus one proof per group |
| Sealed | Employer seals, increases cap or pays a bounded subset | Roster frozen, unique addresses. Invalid aggregate requests zero for every group. Paid never exceeds salary, aggregate paid never exceeds cap. | Constant work on seal and bounded work per call |
| Any | Employer funds directly and requests a balance snapshot | Token allows vault to read balance. Vault derives a fresh encrypted copy for employer on request if initialized. Recheck source handle before and after decryption. Discard stale values on transfer. | One token transfer, one optional snapshot call and permit |
| Attempted | Employee reads own finalized row after attempt | Paid is cumulative actual, not requested. Replays can only pay outstanding. Employer sees all finalized entries. | No extra tx for permitted reads |
| Closed | Employer closes then sweeps to itself as often as needed | No new payments. Only previously attempted entries remain visible to employees. Employer can review every unpaid entry. Never label unattempted rows paid. Late deposits recoverable. | Constant work independent of roster |
| All | Observer inspects metadata and attempts | No private handles granted to observer. Addresses and activity public. | Read only |
Funding is a direct token transfer, not idempotent. Never automatically resend even with identical input proof. Require receipt reconciliation and fresh explicit confirmation for another deposit.
