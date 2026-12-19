# V2 verification protocol

## Separation of evidence

- Local Forge runs use the pinned FHE simulator and OpenZeppelin token fixture. Each append or payment of at most three people runs as a separate transaction in the scale tests. Long sequences in a single transaction reached the simulator's HCU depth limit. Isolation models the transaction boundaries of the application without disabling HCU limits.
- Run `cd contracts && npm test -- --offline --match-contract VaultPayrollTest`. The 1, 3, 5, 10, 25, 50 and 100 recipient fixtures verify payroll accumulation and treasury conservation. Harness gas includes test setup and decryption and is not comparable to chain gas.
- Public verification after installing frontend dependencies: `node web/scripts/check-vault.mjs`. This reads BSC Testnet 97 and checks receipts, senders, destinations, registry, vault identity, event recipients and inactive operator status. No wallet required. An encrypted handle is not evidence of the underlying value.
- Signed tests use disposable test accounts and synthetic amounts. Use the scoped Zama SDK with one-day permits and memory-only storage. Never publish keys or permits. Public submissions expose addresses, periods, ordering, timestamps, receipt gas and group sizes. The test amounts described below are synthetic and intentionally disclosed.

## Reproduction

Create a fresh monthly vault from the registry. Wait for the confirmed mapping, verify token, owner, period and code. Never deposit to the result of an address prediction. Encrypt salary inputs for that vault, in groups of three or fewer. Append with current epoch and count, then seal with a separate fresh proof. Fund by direct confidential transfer encrypted for the token. Do not grant operator access. Do not resend deposits on ambiguous responses.

For 1, 3 and 5 recipients use 10 base units per person and deliberately deposit one extra unit. For 10 use a cap one unit short of 100 and fund 70. Attempt the entire roster under the invalid cap. Raise the cap to 100 and settle all groups. Top up by 31 and retry in the same order. Finish every run with a whole-roster retry and a balance snapshot. Verify grants and private outcomes, close, sweep and refresh the snapshot. All deposits come from the employer. Excess deposits are at risk inside the vault until recovered.

A closed vault is permanently ineligible to pay. It can still receive and return late deposits. External transfers to other addresses cannot be recovered by this contract. Check unpaid obligations before closing. The escrow requires an active employer and the trusted test token. A new employer-month must not be used to duplicate an existing V1 payroll.

## Signed results • BSC Testnet 97

New registry [0x51dF0Ffb47c7343E109E312115659506a3A4abF8](https://testnet.bscscan.com/address/0x51dF0Ffb47c7343E109E312115659506a3A4abF8) deployed for 2,421,949 gas once. The isolated local SDK runner checked token proxy and implementation hashes, underlying, decimals, registry and each vault runtime with immutables, employer, period and inactive operator status. No approval was submitted. One private test harness expected the period and registry in reversed immutable order and stopped before funding. Correcting the order allowed exact byte comparison. The runner also halted before signing on inconsistent nonce reads. Resumption used the prior hash journal, pending and latest nonces and the previous confirmed nonce.

- 202801 • one recipient. Employer and recipient confirmed amounts. Observer denied. Original and retry outputs privately checked (10 then 0 base units). Excess one unit returned and post-sweep snapshot decrypted zero.
- 202810 • ten distinct test addresses in groups 3 + 3 + 3 + 1. The employer decrypted all ten final entries and the aggregate. A second private replay decrypted each of the 40 Attempt outputs. With the cap short by one unit all ten were zero. After raising it, seven received 10 each. Only the final three received 10 each after top-up. The last ten outputs were all zero. One unit remained before sweep and zero after. Two employees independently decrypted salary and cumulative paid, and each received a NotEntitledError on the other's salary. The observer was denied the aggregate. The other eight were checked by employer reconciliation, not individual signatures. Five addresses were disposable one-use test destinations without retained signing keys. No user funds were used.
- The first 10-person private replay took 4.49–6.04 seconds per eight-handle decryption request after permit setup. This is a sample, not a latency guarantee. No inference about plaintext values can be made from public receipt status alone.
- These runs used the Node SDK, not MetaMask. Twenty-five to 100 recipients were simulated only. Real execution at 100 would require 34 append calls and 34 settlement calls in addition to setup, funding, retries and cleanup. The UI must make signature cost visible.

## Cost interpretation

The comparison that matters is the whole operation. For three recipients V1 used 1,695,489 for creation plus 51,210 grant, 2,037,657 settlement and 29,262 revoke (3,813,618 excluding cap correction and retry). V2 used 1,944,348 for vault creation, 1,343,861 append, 606,876 seal, 581,914 deposit, 1,900,795 settlement, 44,840 close and 402,194 sweep (6,824,828 excluding snapshots and retry). V2 isolates funds at the cost of more setup gas and confirmations. These runs occurred at different times and are not a controlled performance comparison.

Totals below include retries and two balance snapshots. Extra cases for 10 include the initial blocked attempts, budget increase, top-up and catch-up attempts. Registry deployment is excluded. Signed tx counts exclude decryption permit signatures. Encryption is cumulative Node SDK time with initial and subsequent proofs mixed. Tx time includes gas estimation, nonce checks, local signing and receipt polling for two confirmations. Poll intervals were shortened after the first run. These timings exclude private verification, process startup and interruptions. They do not measure user interaction or wallet latency.

| Recipients | Create | Append | Seal | Initial deposit | First pass | Retry | Two snapshots | Close + sweep | Extra cases | Total | Per person | Signed tx | Encrypt ms | Tx ms |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 1944348 | 708688 | 606852 | 581914 | 741742 | 693213 | 342454 | 447034 | 0 | 6066245 | 6066245 | 10 | 18762 | 52827 |
| 3 | 1944348 | 1343861 | 606876 | 581914 | 1900795 | 1755208 | 342454 | 447034 | 0 | 8922490 | 2974163 | 10 | 18402 | 31582 |
| 5 | 1944348 | 2301990 | 606864 | 581890 | 3221910 | 2979265 | 342454 | 447034 | 0 | 12425755 | 2485151 | 13 | 23906 | 41389 |
| 10 | 1944348 | 4537291 | 606888 | 581914 | 5958813 | 5958813 | 342454 | 447034 | 13556484 | 33934039 | 3393404 | 29 | 59263 | 90786 |

For all four runs the independent observer request to decrypt the vault's totalPaid returned Zama NotEntitledError for the exact handle, account and vault. Transport failures do not count. In 202803 and 202805 the employer verified all cumulative amounts, two employee wallets per run decrypted their own salary and paid amounts, and those two were denied each other's salaries. Both vault snapshots went from one unit before sweep to zero after. Total gas fees for the 63 signed transactions including deployment were 0.0063770478 tBNB. No signature authorizing an operator was needed.

## Additional Chrome exercise · 202804

A separate four-recipient [vault](https://testnet.bscscan.com/address/0xe415fa8691b70c17235dbe8ec091f9245d3a548b) ran through the local interface on chain 97 with a restricted test signer injected into Chrome. This was not a MetaMask extension test. The employer decrypted the four entries after settlement and checked the sweep. These ten successful transactions were replayed by hash. The rehearsal preceded the final UI recovery and printing changes and is excluded from the benchmark above.

| Action | Block | Gas used | Receipt |
|---|---:|---:|---|
| create | 149221624 | 1944348 | [0x984c1891](https://testnet.bscscan.com/tx/0x984c189148ac7ba966a30e3f61c6eeaa27c426f913bb1123bd03ed1f90a8d9cc) |
| append-0 | 149221680 | 1343873 | [0x4a798cb2](https://testnet.bscscan.com/tx/0x4a798cb26aba35f80b7128882b01412f1b5522e83d0712b1da3408c8ac0c3b92) |
| append-3 | 149221725 | 641076 | [0x59ae8598](https://testnet.bscscan.com/tx/0x59ae859831b203f553e47478b06f82852a83e5596e93a54568d95a98879301e3) |
| seal | 149221791 | 606864 | [0x94342aa1](https://testnet.bscscan.com/tx/0x94342aa140609985a7ed049f79b92385710fbfbff3e7b4604d9608986fc4dd5c) |
| fund | 149221826 | 581914 | [0x76d7ed28](https://testnet.bscscan.com/tx/0x76d7ed28ca2811f0a440230a9acce5f045a6ef1a893a65dcf3835497ae61a1a4) |
| settle-0 | 149221863 | 1900795 | [0xe300793e](https://testnet.bscscan.com/tx/0xe300793ee32153f9e0281bde39cd0b149e4b1c999583eb59cb265010c979928c) |
| settle-3 | 149221912 | 741730 | [0x12be9f04](https://testnet.bscscan.com/tx/0x12be9f0479ff60e9b5c8abc35b59538f6d99d7f530dc056aefce09c9063581c1) |
| close | 149221949 | 44840 | [0x90403cf7](https://testnet.bscscan.com/tx/0x90403cf7c3cefc7420211b6b40a71f92cebf59ab3768dfe023898af5407b6edf) |
| sweep | 149221960 | 402194 | [0x9c82e114](https://testnet.bscscan.com/tx/0x9c82e114ec4ece2fb85c6708236c4ff6d5bcbf99a33cd4ee3f1926fadbed6d1b) |
| snapshot | 149221971 | 188327 | [0xaaab42c3](https://testnet.bscscan.com/tx/0xaaab42c30313188b3059b56523b21173f7f1531f5478dbcb9064e35645235383) |

Fees for this separate UI run were 0.0008395961 tBNB.

In a separate Chrome session for 202810 the test signer decrypted ten rows as employer and one own row per participating employee (two checked). A connected unrelated account had no payslip. The browser's role filter alone does not establish confidentiality. The independent private entitlement checks above test that separately.

## Chrome with the MetaMask extension · 202909

A separate four-address test used the real MetaMask extension on BSC Testnet. The employer rejected an append, retained the full CSV and submitted it again. A short budget blocked both groups in the interface. After raising the cap and funding only the first three salaries, the second group transaction succeeded with no additional payment. A top-up and retry cleared the remaining obligation. Both retry buttons were disabled after decryption. The employer checked all four rows and three recipients independently decrypted their own payslips. An unlisted wallet had no payslip in the UI. A final snapshot after closing and sweeping showed zero. The 14 transactions cost 0.0010269912 tBNB in total and are excluded from the benchmark. The annual history and receipt link display were subsequently refined and retested in Chrome with simulated adapters.
