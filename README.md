# Panjar — down-payment escrow with portable reputation for made-to-order work

**Live demo (Stellar testnet, no wallet needed):** https://panjar.vercel.app  ·  **Demo video (70s):** https://youtu.be/bsfXrniT5oA  ·  **Contract:** [`CAA2IMCKXWFDVXPODHG7KYSTUBZEB6FYRFHSTISNZVDYMRL2UG37R2RM`](https://stellar.expert/explorer/testnet/contract/CAA2IMCKXWFDVXPODHG7KYSTUBZEB6FYRFHSTISNZVDYMRL2UG37R2RM)

Panjar (Indonesian for *down payment*) turns the most common deal in small-scale manufacturing —
*"pay 50% DP, I'll finish it in two weeks, pay the rest when it's ready"* — into a Soroban contract
that both sides can trust, and gives every maker an on-time record that follows them across apps.

## Judge walkthrough (about 60 seconds for the one-click path)

No wallet, no install, no account. Everything below talks to the deployed testnet contract.

**Fastest path:** open https://panjar.vercel.app and press **▶ Happy path**. In about 30–60 seconds the browser
creates three throwaway testnet accounts, locks the down payment (material advance paid to the maker),
marks the piece ready, pays the balance, releases the escrow, and shows the maker's **on-time score**.
The other three buttons do the same for *Late maker refund*, *Ghost buyer* and *Dispute + arbiter*.
Every step links to its transaction on Stellar Expert.

![Panjar landing page with the judge guide and the live testnet ledger](docs/shots/10-landing.png)

![One-click happy path finished: order completed, each step linked to Stellar Expert](docs/shots/11-oneclick-happy.png)

![Maker reputation after the one-click happy path: on-time score 100%](docs/shots/12-reputation.png)

Step by step, if you want to drive each call yourself:

1. **Look without signing.** Open https://panjar.vercel.app and scroll to *On-chain order ledger*.
   It lists the orders stored by the contract, newest first, read with simulation only.
   Click an order id to see its full record (parties, amounts, deadline, spec and proof hashes).
2. **Create demo accounts.** Click *1. Create demo accounts*. The browser generates three throwaway
   testnet keypairs (maker, buyer, arbiter) and funds them with friendbot. Keys never leave the tab.
3. **Pick a scenario preset** and click *2. Maker creates the order*:
   - *Happy path*: Buyer: fund DP → Maker: mark ready → Buyer: pay balance → Buyer: confirm.
   - *Late maker (20s deadline)*: fund the DP and do **not** mark ready. When the deadline passes,
     *Buyer: cancel (maker late)* unlocks and the escrow goes back to the buyer.
   - *Ghost buyer (20s review)*: fund → mark ready and do **not** pay the balance. When the review
     window ends, *Maker: claim DP (buyer ghosted)* unlocks.
   - *Dispute + arbiter*: fund → mark ready → pay balance → *Buyer: dispute* → *Arbiter: split 70/30*.

   The highlighted button is the suggested next step. Steps the contract would reject right now are
   greyed out; tick *Enable every button* to send one anyway and watch the contract reject it.
   Every step links to its testnet transaction on stellar.expert.
4. **Check reputation.** When an order closes, the maker's record and on-time score are shown in
   *Look up reputation or an order* automatically. Paste any address to query another maker or buyer.
5. **Or run it from a terminal:** `cd web && npm install && npm run demo` runs all four outcomes
   against the deployed contract in about 1–2 minutes and prints an explorer link for each transaction.

## What it does

Millions of workshops take custom orders: furniture, tailoring, carpentry, printing, signage,
commissions. Today the terms live in a chat thread and trust is the only enforcement. Both sides get burned:

* **Buyers** pay a DP and the maker goes quiet or misses the deadline by months.
* **Makers** build a custom piece (that nobody else will buy) and the buyer disappears before paying the balance.

Panjar encodes the deal and its exits:

| Situation | What the contract does |
|---|---|
| Buyer accepts the order | Locks the DP. A pre-agreed **material advance** (e.g. 30% of the DP) goes to the maker immediately so they can buy wood/fabric; the rest stays in escrow. |
| Maker marks the piece ready (with a photo hash) | Records whether it was **on time**. Buyer pays the balance into escrow and confirms → maker is paid in full. |
| Maker misses the deadline | Buyer can `cancel_late` and take back everything in escrow. The buyer's maximum loss is the advance they agreed to up front. |
| Buyer goes silent after the piece is ready and never pays the balance | After the review window the maker can `claim_abandoned` and keep the escrowed DP. |
| Buyer paid in full but never confirms | Anyone can call `release_after_review` after the window; the maker is paid. |
| Disagreement (wrong colour, size…) | If the order names an arbiter, either party can `dispute` during the review window; the arbiter `resolve`s with a basis-point split. |

Every closed order updates **public reputation counters** per address (`maker_stats`, `buyer_stats`,
`maker_score` = on-time completion rate in bps). Marketplaces, social shops or lenders can read a
maker's record straight from the contract instead of trusting screenshots of reviews.

### Who it is for

* Small workshops and freelancers who sell made-to-order goods to buyers they have never met
  (cross-city or cross-border), and want to be paid in USDC/EURC/XLM on Stellar.
* Buyers who want the protection of a platform escrow without a platform taking 10–20%.
* Marketplaces / social-commerce apps that want an escrow + reputation primitive they don't have to custody.

The author is a custom furniture maker in Purwokerto, Indonesia; DP disputes are part of the daily job.

### What is new here

Generic milestone escrows exist. Panjar is opinionated about *made-to-order* commerce:
the **material advance** is a first-class term, deadlines and review windows have **automatic
consequences in both directions** (late maker, ghost buyer, silent buyer), and the result of every
order feeds a **portable, on-chain on-time score** that any app can query.

## Status — what is finished and what is not

Finished and verified on testnet:

* Soroban contract (`contracts/panjar`) with 16 entry points, typed errors, events, TTL management. 11 unit tests.
* Deployed to testnet; a scripted end-to-end run exercised all four outcomes (table below).
* Static web app (`web/public`) that runs the whole flow in the browser with throwaway, friendbot-funded keys,
  plus reputation and order lookup. Tested headless in Chrome.
* Judge helpers in the web app: a read-only on-chain order ledger, scenario presets, a suggested next step,
  greyed-out buttons for steps the contract would reject, and **one-click runs** of all four outcomes.
  9 unit tests cover these helpers (`cd web && npm test`).

Not done / honest limitations:

* **Testnet only, not audited.**
* The demo signs with in-browser throwaway keys instead of a real wallet (Freighter/Varial, passkeys). Wallet connect is the next step.
* Demo uses native XLM as the payment token; the contract accepts any Stellar Asset Contract / SEP-41 token (USDC, EURC…), but only XLM was tested on-chain.
* Proof and spec are stored as SHA-256 hashes only; file storage (IPFS etc.) is out of scope.
* The arbiter is a single address chosen per order; there is no arbiter marketplace.
* Reputation counters can be farmed by a maker trading with themselves via a second address; real integrations should weight by volume / counterparty diversity.

## How to run

Requirements: Node.js 22.12+ (for the web demo/scripts); for the contract also Rust (rustup) with the
`wasm32v1-none` target and Stellar CLI 30.x.

### 1. Use the live demo
Open https://panjar.vercel.app and follow the [judge walkthrough](#judge-walkthrough-about-60-seconds-for-the-one-click-path).
Each step links to its testnet transaction.

### 2. Run the end-to-end script against the deployed contract (one command)

```bash
cd web && npm install && npm run demo
```

Creates three fresh testnet accounts via friendbot and runs the happy path, late-maker cancel,
dispute + arbiter split and ghost-buyer claim. Prints a stellar.expert link for every transaction and
writes `deployments/demo-run-latest.json`. Takes ~1–2 minutes. No environment variables or secrets needed.
Optional: `PANJAR_CONTRACT_ID=C... npm run demo` to target your own deployment.

### 3. Run the web app locally

```bash
cd web/public && python3 -m http.server 8787   # or: npx serve web/public
# open http://localhost:8787
```

### 4. Build, test and deploy the contract yourself

```bash
cd web && npm test                           # 9 unit tests for the web helpers
rustup target add wasm32v1-none
cargo test                                   # 11 contract unit tests
stellar contract build                       # -> target/wasm32v1-none/release/panjar.wasm
stellar keys generate me --network testnet --fund
stellar contract deploy --wasm target/wasm32v1-none/release/panjar.wasm --source me --network testnet
```
Then put the new contract id in `web/public/lib/panjar-core.js` (`CONFIG.contractId`) or pass `PANJAR_CONTRACT_ID`.

## Architecture

```
Browser (static app on Vercel)                 Stellar testnet
  one-click runner / step buttons  --sign-->  Panjar contract  CAA2IMCK…R2RM
  throwaway keys, friendbot-funded              |  escrow + material advance
  read-only ledger (simulation only) <--------- |  deadlines, review windows, arbiter split
                                                |  maker_stats / buyer_stats / maker_score
Node script web/demo.mjs  ---------sign------>  same contract, all four outcomes
```

The web app and the terminal demo share `web/public/lib/panjar-core.js`. Nothing is custodial:
every state change is a Soroban invocation signed by the maker, the buyer or the arbiter named in the order.

## Contract interface

```text
create_order(maker, terms) -> u64          terms = { buyer, token, total, dp, advance_bps,
withdraw_offer(id)                                   production_secs, review_secs, arbiter?, spec_hash }
fund(id)                     buyer          locks DP, pays advance, starts deadline
mark_ready(id, proof_hash)   maker          records on-time / late
pay_balance(id)              buyer          total - dp into escrow
confirm(id)                  buyer          releases escrow to maker
release_after_review(id)     anyone         buyer paid but silent past review window
claim_abandoned(id)          maker          buyer never paid balance past review window
cancel_late(id)              buyer          maker missed deadline -> escrow refunded
dispute(id, by, reason_hash) maker|buyer    only with arbiter, only during review window
resolve(id, maker_bps)       arbiter        splits escrow
get_order(id) · order_count() · maker_stats(addr) · buyer_stats(addr) · maker_score(addr)
```

Status machine: `Offered → InProduction → Ready → Completed | Abandoned | Disputed → Resolved`,
`InProduction → CancelledLate`, `Offered → Withdrawn`.

## On-chain proof (Stellar testnet)

* Contract: [`CAA2IMCKXWFDVXPODHG7KYSTUBZEB6FYRFHSTISNZVDYMRL2UG37R2RM`](https://stellar.expert/explorer/testnet/contract/CAA2IMCKXWFDVXPODHG7KYSTUBZEB6FYRFHSTISNZVDYMRL2UG37R2RM)
* Wasm upload transaction: [`09c0f72a1d10c890aadeba509e1af5b1b146c7a2eed1c9a12149312c10f73fe5`](https://stellar.expert/explorer/testnet/tx/09c0f72a1d10c890aadeba509e1af5b1b146c7a2eed1c9a12149312c10f73fe5)
* Deploy transaction: [`cdc7bc31835cbc348cdcbb1f8b1cd9704af811b2981ae4be083e0e1742deb4aa`](https://stellar.expert/explorer/testnet/tx/cdc7bc31835cbc348cdcbb1f8b1cd9704af811b2981ae4be083e0e1742deb4aa)
* Wasm hash: `12691c82e118812ec774a6cf3538abedcd420323aea25645030ddcfbda8ba4dd`
* Payment token in demos: native XLM SAC `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`

End-to-end script run on 2026-12-16 (orders 0–3; maker `GDE6G4ZVXBKHHMLXYSKZIP54GWCFLJY3NTALLVCKAPJTIW55DXWQYW5S`):

| Step | Call | Transaction |
|---|---|---|
| maker creates order | `create_order` | [75918a3f685a…](https://stellar.expert/explorer/testnet/tx/75918a3f685a8f7fb726703e6a22ee71858d01d56536853560ed8baa5f8f0213) |
| buyer funds DP (3 XLM advance to maker) | `fund` | [31b4b8da4153…](https://stellar.expert/explorer/testnet/tx/31b4b8da41539670daa7597bb8e4705b46cd17bc51b9b27205253e9d1ccdff22) |
| maker marks ready with photo hash | `mark_ready` | [b70f870d2151…](https://stellar.expert/explorer/testnet/tx/b70f870d215176b7711dd5f83b84f69fb196b9e3ba0cfee0d7ec4336e7d98443) |
| buyer pays balance into escrow | `pay_balance` | [d9cd5ebcc0c9…](https://stellar.expert/explorer/testnet/tx/d9cd5ebcc0c9630706137a5c711d67c55a4c416c9a41efceb559de4846dd8e28) |
| buyer confirms, escrow released | `confirm` | [9a6fd9b7cf37…](https://stellar.expert/explorer/testnet/tx/9a6fd9b7cf37de00fff557975fec67ecbf7a723dc67accc50d7fe4393e5b16d0) |
| maker creates order (8s deadline) | `create_order` | [8d8147775cfb…](https://stellar.expert/explorer/testnet/tx/8d8147775cfbec9d0606dab7087db24dff47d3f5b7c0bfcc5c4ef30846ed4574) |
| buyer funds DP | `fund` | [eb18ba2d17c3…](https://stellar.expert/explorer/testnet/tx/eb18ba2d17c344d67719f6d09ce7a7b2d74c1b6992263dd8db2d1601af69c426) |
| buyer cancels late order | `cancel_late` | [a5f4993ae4cf…](https://stellar.expert/explorer/testnet/tx/a5f4993ae4cf61f0a6b4e8dce04aa65a5c45959d3ae20ef2da2b97e34c3e94d5) |
| maker creates order with arbiter | `create_order` | [ede891f5b1f4…](https://stellar.expert/explorer/testnet/tx/ede891f5b1f47ad319a052e2e37550479966e5947d7edd3d2be757fa2849c342) |
| buyer funds DP | `fund` | [bb771b47ece4…](https://stellar.expert/explorer/testnet/tx/bb771b47ece405998c2da0c123530ba6c7dd9922395a827b4bb4eababebddafc) |
| maker marks ready | `mark_ready` | [3b69bdb04c02…](https://stellar.expert/explorer/testnet/tx/3b69bdb04c0291d21617b4179da6eddf342d21bf422c12957ce1869a7d674d89) |
| buyer pays balance | `pay_balance` | [e533d3981cd6…](https://stellar.expert/explorer/testnet/tx/e533d3981cd6c6b774f1c5e5b340d00f3afde876c262d9f5083ee22643e95360) |
| buyer disputes (wrong wood colour) | `dispute` | [04021db24f33…](https://stellar.expert/explorer/testnet/tx/04021db24f33689646ddfb6509f503b768a7cfdf475d8e49849b37e3c728820d) |
| arbiter resolves 70% maker / 30% buyer | `resolve` | [5f06a76c93ee…](https://stellar.expert/explorer/testnet/tx/5f06a76c93eeb2939b6b5c791bb9d7a30cce8a92e231d791802e029f2e996140) |
| maker creates order (8s review) | `create_order` | [47e5edbbedbc…](https://stellar.expert/explorer/testnet/tx/47e5edbbedbc8ef920673cfa64ecaffd778383b30415cebe1649a4bd118cfee4) |
| buyer funds DP | `fund` | [4e1f7fe59e2c…](https://stellar.expert/explorer/testnet/tx/4e1f7fe59e2cc1aaa03826e9d7ad3851648e912301b99589419ff225a4e77d08) |
| maker marks ready | `mark_ready` | [27b769570a99…](https://stellar.expert/explorer/testnet/tx/27b769570a9906c490a7043023ca9ed9b630ad6cfbac9ffd3dd9d2c2958233f7) |
| maker claims abandoned DP | `claim_abandoned` | [7a1df5b0c825…](https://stellar.expert/explorer/testnet/tx/7a1df5b0c825d0fb7bcf6af5861ef268492752909ab171390e23f0a008bfc674) |

Full data: [`deployments/demo-run-2026-12-16.json`](deployments/demo-run-2026-12-16.json), [`deployments/testnet.json`](deployments/testnet.json).


### One-click runs from the web app (2026-12-26)

Driven by the new one-click buttons in headless Chrome. All 23 transactions below were confirmed successful on Horizon testnet.
Full data: [`deployments/oneclick-2026-12-26.json`](deployments/oneclick-2026-12-26.json).

| Outcome | Order | Closing transaction |
|---|---|---|
| Happy path → Completed, maker on-time score 100% | #12 | [`confirm` 536b40373d…](https://stellar.expert/explorer/testnet/tx/536b40373d8a19b02dbfe4a6c6290dd224ed1f19be5066fa0717e13c5a45372b) |
| Late maker → CancelledLate, escrow back to the buyer | #13 | [`cancel_late` 9c3ea56fa2…](https://stellar.expert/explorer/testnet/tx/9c3ea56fa2e2d592439afd62a7914273ca37f2111c7f9cd9f54c769c3e84d25b) |
| Ghost buyer → Abandoned, maker keeps the DP | #14 | [`claim_abandoned` 170a597c6c…](https://stellar.expert/explorer/testnet/tx/170a597c6c2574b1e31eb14d1d2c21ba4a39e901d00a65f129d741fc62160f23) |
| Dispute → Resolved, arbiter split 70/30 | #15 | [`resolve` 1faccff141…](https://stellar.expert/explorer/testnet/tx/1faccff141ad489873eedf399e73e9ce5bb7ebee7a47bc1f56fe500bbc910721) |
| Happy path again (screenshots above) | #16 | [`confirm` 89779086f1…](https://stellar.expert/explorer/testnet/tx/89779086f106b1833d1b9963fe063c26966cbaaa2dad6d1ca11f2a3d6d7d3d3e) |

![On-chain order ledger showing all four outcomes](docs/shots/13-ledger.png)

## Repository layout

```
contracts/panjar/src/lib.rs   Soroban contract
contracts/panjar/src/test.rs  unit tests
web/public/                   static web app (index.html, app.js, lib/panjar-core.js, vendored stellar-sdk 17.4.0)
web/test/                     unit tests for the web helpers (next-step guide, hex formatting, order view)
web/demo.mjs                  end-to-end testnet script
deployments/                  contract id, tx hashes
docs/shots/                   screenshots from the headless browser test (10–14 are the 2026-12-26 one-click UI)
```

## License

MIT
