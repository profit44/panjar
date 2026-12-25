// Unit tests for the pure judge-facing helpers in web/public/lib/panjar-core.js.
// Run: cd web && npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { toHex, statusIndex, statusName, actionGuide, describeOrder, fmtXlm, SCENARIO_PLANS } from "../public/lib/panjar-core.js";

const hexBytes = [0x0a, 0x24, 0x23, 0x6a];
const HEX = "0x0a24236a";

test("toHex handles every shape the SDK returns", () => {
  assert.equal(toHex(Uint8Array.from(hexBytes)), HEX);
  assert.equal(toHex({ type: "Buffer", data: hexBytes }), HEX);
  assert.equal(toHex({ 0: 10, 1: 36, 2: 35, 3: 106 }), HEX);
  assert.equal(toHex(hexBytes), HEX);
  assert.equal(toHex(null), null);
});

test("status helpers accept index or name", () => {
  assert.equal(statusIndex(2), 2);
  assert.equal(statusIndex("Ready"), 2);
  assert.equal(statusName("CancelledLate"), "CancelledLate");
  assert.equal(statusName(5), "CancelledLate");
});

const terms = (arbiter) => ({ buyer: "GB", token: "CD", total: 200000000n, dp: 100000000n, advance_bps: 3000, production_secs: 60n, review_secs: 45n, arbiter });
const order = (o) => ({ id: 1n, maker: "GM", terms: terms(null), status: 0, escrow: 0n, paid_to_maker: 0n, balance_paid: false, created_at: 1000n, funded_at: 0n, deadline: 0n, ready_at: 0n, on_time: false, proof_hash: null, ...o });

test("offered: only fund is allowed", () => {
  const g = actionGuide(order({ status: 0 }), 1000);
  assert.equal(g.next, "fund");
  assert.deepEqual(Object.entries(g.allowed).filter(([, v]) => v).map(([k]) => k), ["fund"]);
});

test("in production: cancel_late only after the deadline", () => {
  const o = order({ status: 1, funded_at: 1000n, deadline: 1060n });
  assert.equal(actionGuide(o, 1030).allowed.cancel_late, false);
  assert.equal(actionGuide(o, 1060).allowed.cancel_late, false); // contract uses strict >
  const late = actionGuide(o, 1061);
  assert.equal(late.allowed.cancel_late, true);
  assert.equal(late.next, "cancel_late");
  assert.equal(late.allowed.mark_ready, true);
});

test("ready unpaid: claim_abandoned only after review window", () => {
  const o = order({ status: 2, ready_at: 2000n });
  assert.equal(actionGuide(o, 2045).allowed.claim_abandoned, false);
  assert.equal(actionGuide(o, 2046).next, "claim_abandoned");
  assert.equal(actionGuide(o, 2010).next, "pay_balance");
});

test("ready paid: confirm, dispute only with arbiter, release after window", () => {
  const noArb = order({ status: 2, ready_at: 2000n, balance_paid: true });
  assert.equal(actionGuide(noArb, 2010).next, "confirm");
  assert.equal(actionGuide(noArb, 2010).allowed.dispute, false);
  const arb = order({ status: 2, ready_at: 2000n, balance_paid: true, terms: terms("GA") });
  assert.equal(actionGuide(arb, 2010).allowed.dispute, true);
  assert.equal(actionGuide(arb, 2046).allowed.dispute, false);
  assert.equal(actionGuide(arb, 2046).allowed.release_after_review, true);
  assert.equal(actionGuide(arb, 2046).allowed.claim_abandoned, false);
});

test("disputed: only resolve; closed: nothing", () => {
  assert.equal(actionGuide(order({ status: 7 }), 1).next, "resolve");
  for (const s of [3, 4, 5, 6, 8]) {
    const g = actionGuide(order({ status: s }), 1);
    assert.equal(g.next, null);
    assert.ok(Object.values(g.allowed).every((v) => !v));
  }
});

test("describeOrder prints hashes as hex and amounts in XLM", () => {
  const txt = describeOrder(order({ status: "Completed", proof_hash: { 0: 10, 1: 36, 2: 35, 3: 106 }, ready_at: 1500n, on_time: true, terms: { ...terms(null), spec_hash: Uint8Array.from(hexBytes) } }));
  assert.match(txt, /Order #1 · Completed/);
  assert.match(txt, /Proof hash: 0x0a24236a/);
  assert.match(txt, /Spec hash:  0x0a24236a/);
  assert.match(txt, /Total 20 XLM/);
  assert.equal(fmtXlm(35_000_000n), "3.5 XLM");
});

test("one-click plans cover the four outcomes and end in the matching closed status", () => {
  const ends = { happy: "Completed", late: "CancelledLate", ghost: "Abandoned", dispute: "Resolved" };
  assert.deepEqual(Object.keys(SCENARIO_PLANS).sort(), Object.keys(ends).sort());
  for (const [name, plan] of Object.entries(SCENARIO_PLANS)) {
    assert.equal(plan.endsIn, ends[name]);
    assert.equal(plan.steps[0].act, "create_order");
    assert.equal(plan.steps[1].act, "fund");
    for (const s of plan.steps) {
      if (s.wait) assert.ok(["cancel_late", "claim_abandoned"].includes(s.wait));
      else assert.ok(["maker", "buyer", "arbiter"].includes(s.role), name + " step role");
    }
  }
  // Timed exits must wait for the window before the closing call.
  const late = SCENARIO_PLANS.late.steps.map((s) => s.act || "wait:" + s.wait);
  assert.deepEqual(late, ["create_order", "fund", "wait:cancel_late", "cancel_late"]);
  const ghost = SCENARIO_PLANS.ghost.steps.map((s) => s.act || "wait:" + s.wait);
  assert.deepEqual(ghost, ["create_order", "fund", "mark_ready", "wait:claim_abandoned", "claim_abandoned"]);
  // Dispute needs an arbiter named in the order, and the arbiter signs the split.
  assert.equal(SCENARIO_PLANS.dispute.arbiter, true);
  assert.equal(SCENARIO_PLANS.dispute.steps.at(-1).role, "arbiter");
  assert.equal(SCENARIO_PLANS.happy.steps.at(-1).act, "confirm");
});
