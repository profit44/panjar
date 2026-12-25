# Panjar — suggested DoraHacks BUIDL #55002 refresh

BUIDL: https://dorahacks.io/build/55002
Live demo: https://panjar.vercel.app
Source: https://github.com/profit44/panjar

This file is a draft for the DoraHacks description. It has not been posted.

## What changed since the 16 Dec submission

- 24 Dec: judge UX — read-only on-chain order ledger, scenario presets, suggested next step, greyed-out buttons the contract would reject.
- 26 Dec: **one-click runs**. A judge with no wallet and no funded Freighter account can press one button and watch a full outcome on the real testnet contract: happy path, late-maker refund, ghost buyer, or dispute + arbiter split. The browser creates throwaway friendbot-funded accounts, signs every step, links each transaction on Stellar Expert, and shows the maker's on-time score.

## Suggested description addition (paste near the top)

**Try it in one click, no wallet:** open https://panjar.vercel.app and press **▶ Happy path**. In under a minute the browser funds three throwaway testnet accounts and runs the real contract: buyer locks the DP (material advance to the maker) → maker marks ready → buyer pays the balance → buyer confirms → maker on-time score updates. Three more buttons run the late-maker refund, the ghost-buyer claim, and the arbiter split.

**Verified on Stellar testnet (26 Dec 2026, one-click web runs)**

- Contract: [CAA2IMCKXWFDVXPODHG7KYSTUBZEB6FYRFHSTISNZVDYMRL2UG37R2RM](https://stellar.expert/explorer/testnet/contract/CAA2IMCKXWFDVXPODHG7KYSTUBZEB6FYRFHSTISNZVDYMRL2UG37R2RM)
- Happy path, order #12 → Completed: [confirm 536b40373d…](https://stellar.expert/explorer/testnet/tx/536b40373d8a19b02dbfe4a6c6290dd224ed1f19be5066fa0717e13c5a45372b)
- Late maker, order #13 → CancelledLate: [cancel_late 9c3ea56fa2…](https://stellar.expert/explorer/testnet/tx/9c3ea56fa2e2d592439afd62a7914273ca37f2111c7f9cd9f54c769c3e84d25b)
- Ghost buyer, order #14 → Abandoned: [claim_abandoned 170a597c6c…](https://stellar.expert/explorer/testnet/tx/170a597c6c2574b1e31eb14d1d2c21ba4a39e901d00a65f129d741fc62160f23)
- Dispute, order #15 → Resolved 70/30: [resolve 1faccff141…](https://stellar.expert/explorer/testnet/tx/1faccff141ad489873eedf399e73e9ce5bb7ebee7a47bc1f56fe500bbc910721)

Deploy tx (16 Dec): [cdc7bc3183…](https://stellar.expert/explorer/testnet/tx/cdc7bc31835cbc348cdcbb1f8b1cd9704af811b2981ae4be083e0e1742deb4aa)

Tests: 11 contract unit tests + 9 web helper tests, all passing.

Screenshots: docs/shots/10-landing.png, docs/shots/11-oneclick-happy.png, docs/shots/12-reputation.png, docs/shots/13-ledger.png.

No demo video was recorded.
