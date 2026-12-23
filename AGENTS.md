# AGENTS.md

Panjar: Soroban down-payment escrow + reputation. See README.md for the full description.

- One command demo against the deployed testnet contract: `cd web && npm install && npm run demo` (no env vars, no secrets).
- Contract tests: `cargo test` (Rust via rustup, target `wasm32v1-none`). Build: `stellar contract build` (Stellar CLI 30.x).
- Web helper tests: `cd web && npm test` (Node.js built-in test runner, no extra deps).
- Web app: static files in `web/public`; serve with any static server. Config in `web/public/lib/panjar-core.js`.
- Deployed contract id and tx hashes: `deployments/`.
- Never commit secret keys. Demos use friendbot-funded throwaway testnet keys generated at runtime.
