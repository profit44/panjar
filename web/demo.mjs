#!/usr/bin/env node
// End-to-end Panjar demo on Stellar testnet.
// Creates throwaway maker / buyer / arbiter accounts (funded by friendbot), then runs
// four real orders through the contract: happy path, late maker, dispute, ghost buyer.
// Usage:  cd web && npm install && npm run demo
import * as S from "@stellar/stellar-sdk";
import { writeFileSync, mkdirSync } from "node:fs";
import { makePanjar, CONFIG, STATUS, XLM, fmtXlm } from "./public/lib/panjar-core.js";

const P = makePanjar(S, { ...CONFIG, contractId: process.env.PANJAR_CONTRACT_ID || CONFIG.contractId });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = [];

async function step(label, kp, method, args) {
  const { hash, result } = await P.send(kp, method, args);
  log.push({ label, method, hash });
  console.log("  ✔ " + label.padEnd(44) + " " + CONFIG.explorer + "/tx/" + hash);
  return result;
}

async function status(id) {
  const o = await P.view("get_order", { id: BigInt(id) });
  return STATUS[o.status] ?? o.status;
}

const maker = S.Keypair.random();
const buyer = S.Keypair.random();
const arbiter = S.Keypair.random();
console.log("Contract:", P.cfg.contractId);
console.log("Funding throwaway testnet accounts with friendbot…");
await Promise.all([maker, buyer, arbiter].map((k) => P.friendbot(k.publicKey())));
console.log("  maker  ", maker.publicKey());
console.log("  buyer  ", buyer.publicKey());
console.log("  arbiter", arbiter.publicKey());

const spec = await P.sha256("Teak dining table 180x90cm, natural finish, 6 chairs");
const base = {
  buyer: buyer.publicKey(),
  total: 20n * XLM,
  dp: 10n * XLM,
  advanceBps: 3000, // 30% of the DP released for materials
  specHash: spec,
};

console.log("\n1) Happy path: DP -> advance -> ready -> balance -> confirm");
const a = await step("maker creates order", maker, "create_order", {
  maker: maker.publicKey(), terms: P.terms({ ...base, productionSecs: 3600, reviewSecs: 600 }),
});
await step("buyer funds DP (3 XLM advance to maker)", buyer, "fund", { id: a });
await step("maker marks ready with photo hash", maker, "mark_ready", { id: a, proof_hash: await P.sha256("photo-of-finished-table.jpg") });
await step("buyer pays balance into escrow", buyer, "pay_balance", { id: a });
await step("buyer confirms, escrow released", buyer, "confirm", { id: a });
console.log("     status:", await status(a));

console.log("\n2) Late maker: deadline passes, buyer cancels and gets escrow back");
const b = await step("maker creates order (8s deadline)", maker, "create_order", {
  maker: maker.publicKey(), terms: P.terms({ ...base, productionSecs: 8, reviewSecs: 600 }),
});
await step("buyer funds DP", buyer, "fund", { id: b });
await sleep(15000);
await step("buyer cancels late order", buyer, "cancel_late", { id: b });
console.log("     status:", await status(b));

console.log("\n3) Dispute: arbiter splits escrow 70/30");
const c = await step("maker creates order with arbiter", maker, "create_order", {
  maker: maker.publicKey(), terms: P.terms({ ...base, productionSecs: 3600, reviewSecs: 600, arbiter: arbiter.publicKey() }),
});
await step("buyer funds DP", buyer, "fund", { id: c });
await step("maker marks ready", maker, "mark_ready", { id: c, proof_hash: await P.sha256("chair-photo.jpg") });
await step("buyer pays balance", buyer, "pay_balance", { id: c });
await step("buyer disputes (wrong wood colour)", buyer, "dispute", { id: c, by: buyer.publicKey(), reason_hash: await P.sha256("colour is darker than agreed") });
await step("arbiter resolves 70% maker / 30% buyer", arbiter, "resolve", { id: c, maker_bps: 7000 });
console.log("     status:", await status(c));

console.log("\n4) Ghost buyer: piece ready, buyer never pays, maker keeps escrowed DP");
const d = await step("maker creates order (8s review)", maker, "create_order", {
  maker: maker.publicKey(), terms: P.terms({ ...base, productionSecs: 3600, reviewSecs: 8 }),
});
await step("buyer funds DP", buyer, "fund", { id: d });
await step("maker marks ready", maker, "mark_ready", { id: d, proof_hash: await P.sha256("cabinet.jpg") });
await sleep(15000);
await step("maker claims abandoned DP", maker, "claim_abandoned", { id: d });
console.log("     status:", await status(d));

const ms = await P.view("maker_stats", { maker: maker.publicKey() });
const bs = await P.view("buyer_stats", { buyer: buyer.publicKey() });
const score = await P.view("maker_score", { maker: maker.publicKey() });
console.log("\nMaker reputation:", { ...ms, volume: fmtXlm(ms.volume) }, "on-time score (bps):", score);
console.log("Buyer reputation:", bs);

mkdirSync("../deployments", { recursive: true });
const out = {
  network: "testnet", contractId: P.cfg.contractId, ranAt: new Date().toISOString(),
  accounts: { maker: maker.publicKey(), buyer: buyer.publicKey(), arbiter: arbiter.publicKey() },
  orders: { happy: Number(a), late: Number(b), dispute: Number(c), ghost: Number(d) },
  steps: log,
};
writeFileSync("../deployments/demo-run-latest.json", JSON.stringify(out, null, 2));
console.log("\nSaved deployments/demo-run-latest.json");
