# Phase 0 evidence · 17 Dec 2026

Read-only snapshot from BSC Testnet at block 148926536. Re-run from web with `node scripts/check-network.mjs`. Source addresses from [Zama Season 6](https://www.zama.org/post/zama-developer-program-mainnet-season-6-build-confidential-finance-on-bnb-chain) and [HackQuest](https://www.hackquest.io/hackathons/BNB-Privacy-Hackathon).

| Check | Evidence |
|---|---|
| Chain | 97 (0x61) |
| Wrapper | [cUSDCMock](https://testnet.bscscan.com/address/0xbD875FBC6048461f703691793049Da082CeF9e78), 6 decimals |
| Underlying | [USDCMock](https://testnet.bscscan.com/address/0xf468c93b4f9c5fc72698d0674b7c5c61ced124dc), 6 decimals, rate 1 |
| ERC-1967 implementation | 0xc2200ccdb8900a7678f0223528536332c2496795 |
| Selector scan | wrap, confidentialTransfer, confidentialTransferFrom, setOperator, confidentialBalanceOf present. Byte matches do not establish semantics. |
| mint(address,uint256) | eth_call simulation did not revert. No tokens issued. |
| Direct transfer transaction, block, explorer | Pending at baseline, see results below |
| Same handle decrypted by recipient, denied to third wallet | Pending at baseline, see results below |
| Payroll deployment, operator, settlement and retry | Pending at baseline, see results below |

No local fixture is a live network receipt. Never store private keys, permits, real salary values or identifiable employee details here.

Browser builder observed an SDK encryption-only smoke check on Chrome using a synthetic address on chain 97. The relayer returned 202 then 200 in about 20 seconds. Execution stopped before signing or sending. This does not verify settlement or decryption.

Additional Chrome check on the Vite app used synthetic A/B addresses, a mock EIP-1193 provider and a dummy amount. Encryption reached the isolated wallet request boundary. The provider blocked the request. No live wallet signed and nothing was broadcast.

## Disposable account preparation

Three independent disposable test roles were used. The web UI still uses an injected wallet. The accounts are not network-restricted by their addresses. Never fund them with real assets.

RPC chain 97 at block 148931226 returned 0 tBNB for sender, recipient and observer. Only the sender needs test gas for the direct transfer. At this initial snapshot no tokens had arrived. See confirmed results below.

## Funding confirmed

[BNB Chain faucet transaction](https://testnet.bscscan.com/tx/0x9db3e8990facd55f9315dbecee94786bdda9e85a0779430e624368d4b2f7118a) credited 0.1 tBNB to the sender at block 148931724. Network checks repeated at 148931851. The faucet transaction alone is not evidence of an encrypted transfer.

## Phase 0 direct token integration · 2026-12-17

All entries use disposable wallets and synthetic data. No real salaries. BSC Testnet 97.

| Action | Block | Receipt |
|---|---:|---|
| Mint 10 USDCMock | 148932806 | [success](https://testnet.bscscan.com/tx/0xee214da30c992fe0263f0174abea9cf22c59bfe7714509ed9717dd4efa8f61ad) |
| Approve 10 to wrapper | 148932864 | [success](https://testnet.bscscan.com/tx/0xf55bd59eb4da2bea3486ce37615675637196eec2d3103c424c1983d240cfe33e) |
| Wrap 10 | 148932905 | [success](https://testnet.bscscan.com/tx/0x60eda41d130db186c4614475c27d64cfa6d5f4899794962a8bf382fff3c14fc2) |
| Confidential transfer | 148932991 | [success](https://testnet.bscscan.com/tx/0x64d278c7aff30bc080afd115f3ee198af1ed7ed61ddc9d89882e34bead8a14d3) |

Chrome ran the production encryption module. A separate local signer sent the transaction. The Node SDK requested decryption with one-day permits scoped to cUSDCMock. No MetaMask UI or payroll contract participated. Live observed output from two separate processes targeting the same event:

~~~text
ACL confirmed at block 148933026 for the wrapper and recipient only among the checked roles. Public decryption disabled.
PASS recipient decrypted exactly the intended test amount.
ACL confirmed at block 148933100 for the wrapper and recipient only among the checked roles. Public decryption disabled.
PASS observer denied by Zama NotEntitledError for the same transfer handle.
~~~

The locally checked expected amount was one synthetic cUSDCMock. The ACL checks queried wrapper, recipient and observer. These results do not exclude access by the sender. The public receipt alone cannot prove either private result. To recheck public evidence from web/:

~~~sh
node scripts/check-transfer.mjs 0x64d278c7aff30bc080afd115f3ee198af1ed7ed61ddc9d89882e34bead8a14d3 0x5b6C894182bD49138f3fBB7eAE796d83e86E48ec 0x9829C37967C42DFdC022402d889B2bdAFA099dfF
~~~

The separate payroll contract deployment and operator path are recorded below. Do not resubmit these transactions.

### Direct transfer follow-up

Read-only verification at 148933170 showed nonce 4, pending nonce 4, 0.0998943658 tBNB left and wrapper allowance 0. Independent reviewer checked the output handle ACL for the sender as well as wrapper and recipient. Each had access, the observer did not. Chrome rendered the receipt with the decryption control disabled for a disconnected viewer.

## VeilPayroll deployment preflight

On chain 97, sender nonce 4 derives the address 0xca014197cbC3A30f9f3ac126163b0E9d56511fC7. Factory-free constructor call using the canonical cUSDCMock address simulated at 953438 gas. Expected runtime keccak256 from eth_call is 0xd15cffd30077a2ccd424116b8558470dfea3cf006e8943844ebefb7e852c1581. Initial isOperator returned false. The following signed test is separate from the direct transfer above.

## Phase 0 payroll integration · 17 Dec 2026

[Deployed single-recipient VeilPayroll](https://testnet.bscscan.com/address/0xca014197cbC3A30f9f3ac126163b0E9d56511fC7). Runtime matches the simulated hash above. Synthetic period 202612.

- [deploy](https://testnet.bscscan.com/tx/0xd38f700e337f9b32a2e36de634f8ea0bb3c2d48768417e815b6190acca1dca45) at block 148934177
- [grant](https://testnet.bscscan.com/tx/0x20e4346599db8c3abbfc6520549ebd0c2b723d20f4cdea09b5316c595d85e226) at block 148934293
- [pay](https://testnet.bscscan.com/tx/0x15e4882fabba3db8f5aee7ebe784316b1e0e3e1337494bddc42bfb30f9dcb80a) at block 148934307
- [retry](https://testnet.bscscan.com/tx/0x73a151e376d9e1e6985e72418bc38e96f771e6e4b37baf11a2a2b15d023a46b6) at block 148934318
- [revoke](https://testnet.bscscan.com/tx/0x0df313ee96691f0f4a0588218e2c02b916f6704d8a748a363c98d219de16741d) at block 148934329

The first payment was 1 cUSDCMock, the retry transferred 0, and cumulative paid remained 1. The recipient and observer runs exited successfully. Observed local output:

~~~text
PASS operator revoked.
PASS payroll ACL at block 148934841 for salary, both attempts and cumulative paid. Observer and public access disabled.
PASS recipient verified intended salary and first payment, zero additional payment on retry, and exact cumulative paid.
PASS payroll ACL at block 148934926 for salary, both attempts and cumulative paid. Observer and public access disabled.
PASS observer denied by Zama NotEntitledError for all four payroll handles.
~~~

The fixed test wallet runner was outside the repo. These private results are not derivable from receipts alone. The unsigned smoke and exercise Node processes stayed alive after final PASS output. State and receipts were rechecked separately before stopping idle workers. Do not resubmit. From the project root after building contracts, recheck the public evidence with:

~~~sh
node web/scripts/check-payroll.mjs $(node -p "Object.values(require('./deployments/97.json').transactions).join(' ')")
~~~

## Phase 1 · VeilPayrollBatch preflight

The grouped contract uses its own address, proof domain and ACL. On BSC Testnet 97 at block 148937478 the disposable sender held 0.0996460142 tBNB with nonce 9 and no active operator grant to the predicted address. Unsigned deployment simulation estimated 1,828,759 gas. The test uses distinct recipients A, B and C, plus a separate observer. Synthetic amounts 0.40, 0.35, 0.25. Expected total 1.00. Check invalid budget 0.99 and corrected budget 1.00 before any settlement. A public event alone does not establish what moved.

### Phase 1 · live results

[VeilPayrollBatch](https://testnet.bscscan.com/address/0x3147d666a3A0c8D012FF313fb2Ae29F1b4c77406) was deployed and tested with synthetic values. See [all seven hashes](../deployments/97-batch.json). Run node web/scripts/check-batch.mjs from the repo root after building contracts. It verifies public evidence only.

| Operation | Block | Gas used |
|---|---:|---:|
| Deploy | 148938552 | 1813201 |
| Create | 148938614 | 1695489 |
| Increase | 148938674 | 469069 |
| Grant | 148938709 | 51210 |
| Settle | 148938727 | 2037657 |
| Retry | 148938768 | 1782721 |
| Revoke | 148938778 | 29262 |

One and two recipient simulations estimated 932865 and 1493765 gas. The three-recipient transaction used 2037657 gas. The sender decrypted the invalid 0.99 budget flag with zero paid, then verified the accepted 1.00 budget before granting access. No attempted payment under the invalid budget was broadcast. Employer checked the individual transfers, zero retries and unchanged total. Recipient A and the observer used separate one-day contract-scoped permits. B and C were checked through ACL and employer reconciliation, not separate signatures. Observed private runner results:

~~~text
PASS operator revoked.
PASS ACL matrix at block 148938783 for 16 handles, including employee isolation and observer/public denial.
PASS employer verified all salaries, budget, both attempts per employee, cumulative payments and unchanged exact total
PASS recipient verified own salary, first transfer, zero retry and cumulative paid
PASS recipient denied by Zama NotEntitledError for 12 unauthorized handles.
PASS observer denied by Zama NotEntitledError for 16 unauthorized handles.
~~~

### Employee history read check

Using the BSC Testnet PublicNode endpoint, an EntryLocked query filtered to test recipient A over blocks 148938552–148939551 returned exactly one 202612 entry at block 148938727. The transaction matched the recorded settlement. This confirms event discovery, not the amount.

Employee adapter · Chrome on localhost, read-only BSC 97. For all three public recipient addresses in record.ts, createEmployeeClient.history('first') matched block 148938727. load(employer, 202612) returned the selected recipient and recheck confirmed unchanged encrypted handles. The simulated provider supported only eth_accounts and eth_chainId. Real RPC reads, no signatures, private amounts or wallet ownership claims.

## Phase 3 · read-only UI checks, replay and 1–3 recipient browser benchmark · 17 Dec 2026

All checks below ran against live BSC Testnet 97 RPC (`https://bsc-testnet.bnbchain.org` and `https://bsc-testnet-rpc.publicnode.com`) with **zero signed transactions broadcast**. No live funds moved and no recorded runs were repeated.

- **Public replay & network probe (block 148958987)**:
  - `node web/scripts/check-network.mjs`: verified chain 97, `cUSDCMock` (6 decimals, rate 1, 5 selectors), `USDCMock` mint `eth_call` simulation (`no revert`, `broadcast: false`).
  - `node web/scripts/check-batch.mjs`: verified all 7 `VeilPayrollBatch` receipts (`deploy`, `create`, `increase`, `grant`, `settle`, `retry`, `revoke`) and matching events.
  - `node web/scripts/check-payroll.mjs`: verified all 5 Phase 0 single-recipient receipts and revoked operator.
  - `node web/scripts/check-transfer.mjs`: verified Phase 0 direct `ConfidentialTransfer` receipt at block `148932991`.
- **Read-only Chrome UI checks (390 / 768 / 1440px, real BSC 97 RPC, no signing)**:
  - `/employee`: for all 3 recipients in `web/src/record.ts`, `First blocks` discovered `December 2026`, loaded the locked payslip with 3 `Encrypted` fields, zero horizontal overflow, empty `localStorage`/`sessionStorage`, zero page errors.
  - `/app/treasury`: for recorded employer `0x5b6C…48ec`, loaded live `0.098858 tBNB`, `0 USDCMock`, `cUSDCMock` `Encrypted`, operator `Inactive.`, zero horizontal overflow, empty storage, zero page errors.
- **Browser UI real-SDK encryption + live chain-97 `eth_estimateGas` benchmark (`/app/payroll/new`, stopped before signing via EIP-1193 `4001`)**:
  - Uses production Vite bundle, real `@zama-fhe/sdk` WASM worker + Zama relayer proof generation, and live BSC Testnet 97 `eth_estimateGas` against deployed `VeilPayrollBatch` (`0x3147…7406`) for unused periods `2027-01`..`2027-03`. Execution stops before wallet dispatch (`broadcast: false`); does not replace a live signed receipt (already recorded in Phase 1 above).

| Recipients | Encrypted handles (salaries + budget) | Browser encrypt + estimate latency | Approx. chain-97 `estimateGas` (`createRun`) | App padded gas limit (`×1.25 + 8,000`) | Calldata |
|---:|---:|---:|---:|---:|---:|
| 1 (cold key load) | 2 | 20.6s | 1,067,713 | 1,342,641 | 612 B |
| 2 (warm cache) | 3 | 9.4s | 1,388,221 | 1,743,276 | 708 B |
| 3 (warm cache) | 4 | 8.9s | 1,710,096 | 2,145,620 | 804 B |

For comparison, the Phase 1 live 3-recipient `createRun` transaction at block `148938614` consumed `1,695,489` gas and 3-recipient `settle` at block `148938727` consumed `2,037,657` gas.

## Signed Chrome rehearsal · 17 Dec 2026 · period 202701

Production Vite preview in Chrome, live BSC Testnet 97 and Zama. Playwright operated the unmodified UI using a local EIP-1193 test provider. The provider signed the UI's transactions with disposable accounts outside the repository. No MetaMask extension, mocked receipts, simulated decryption or mainnet funds. This is a separate run from the December archive. The employer and A reused test accounts. B and C used fresh test addresses. No test credentials are required to run the public check.

| UI action | Block | Transaction |
| --- | --- | --- |
| CSV import, Review payroll, Encrypt and create | 149006065 | [Create](https://testnet.bscscan.com/tx/0x28964399e9f54c380da8757f760ed62e4de26067d0a53aab441012279c66c359) |
| Grant access for up to ten minutes | 149006134 | [Grant](https://testnet.bscscan.com/tx/0x88fb905bf8dc6ee0188a4266dd8887781214a25ef29a1bd78a692464ef9b7604) |
| Settle A and B, leaving C unchecked | 149006143 | [First payment](https://testnet.bscscan.com/tx/0x09390bae5fb7a4f86fa4d8f62d4449b1d23164b2386079f795084ca75e468c8b) |
| Retry settlement for C only | 149006168 | [Remaining payment](https://testnet.bscscan.com/tx/0x2e2427ab598815d898935d374960a31a58f9c4d51fc2f05c4943986cf00da210) |
| Revoke access | 149006194 | [Revoke](https://testnet.bscscan.com/tx/0x834708c5b34d2e4c6835544934f861b80cc3776d4828f2c32f36888fe1066610) |

Public replay from the project root after installing web dependencies: `node web/scripts/check-ui.mjs`. Verified five successful transactions, recipient subsets, matching encrypted transfer events, grant expiry and revocation. Total gas fee 0.0003986447 tBNB. The script also checks current operator state, so run it outside any subsequent active grant.

Private UI assertions passed separately. Treasury before and after used each wallet on /app/treasury. A missing pre-payment balance handle on each new wallet counted as zero. Employer decrypted the three rows before settlement, after the first two payments and after retry. All four balance changes matched the synthetic payroll exactly. Each employee opened /employee, searched by employer and month and decrypted their own salary, actual paid and zero outstanding. No private amount is inferred from explorer data. The SDK requested 30-day decryption permits, distinct from the short token operator grant. No additional settlement was sent after full payment.

## Operator renewal regression · 18 Dec 2026 · local simulation only

The signed grant and revoke receipts above remain historical evidence. A confirmed `OperatorSet` records the expiry for that grant. The token’s `isOperator` query returns only an active flag. Another tab can renew access without changing the flag observed at the next check.

Vitest and Playwright simulated an external renewal. In the Chrome fixture, the local receipt listed 10:10 UTC. A renewal elsewhere kept access active past that time. Payroll and Treasury showed the last check separately from the tab’s receipt and left the current expiry unknown. An inactive check cleared the displayed receipt time. The fixture sent no transactions. This regression used no live wallet, new signature or testnet broadcast. See the [test plan](TEST_PLAN.md) for reproduction steps.

## V2 design baseline • read-only replay, 18 Dec 2026

Replayed the Phase 0 transfer above with check-transfer.mjs and the five 202701 calls with check-ui.mjs. V1 operator was inactive. On chain 97 near block 149217318, persistAllowed on the transfer event's actual handle returned true for the recipient and false for the test observer. isAllowedForDecryption returned false. This checks current ACL state only. The signed participant and observer decryption results above are historical. No V2 transfer claimed.
Design review at BSC 97 block 149217494: read-only eth_call of cUSDCMock confidentialTransfer from the recorded employer to the V1 batch contract returned a nonzero handle with both the archived external proof and the existing balance handle. Dispatch compatibility only, no amount or persistent effect. A signer can send another deposit with the same proof. Never retry funding blindly.

## V2 • isolated payroll vaults

See [validation and limitations](V2_VALIDATION.md) and the [chain 97 receipt manifest](../deployments/97-vault.json). Independent of the V1 recordings above. Verify from the project root with `node web/scripts/check-vault.mjs` after installing frontend dependencies.
