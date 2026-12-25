// Panjar shared client logic. Works in Node (pass the imported SDK) and in the
// browser (pass window.StellarSdk from the UMD bundle). No secrets live here.

export const CONFIG = {
  network: "testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
  friendbot: "https://friendbot.stellar.org",
  // Panjar contract deployed on Stellar testnet
  contractId: "CAA2IMCKXWFDVXPODHG7KYSTUBZEB6FYRFHSTISNZVDYMRL2UG37R2RM",
  // Native XLM Stellar Asset Contract on testnet (used as the payment token in demos)
  xlmSac: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
  explorer: "https://stellar.expert/explorer/testnet",
};

export const STATUS = [
  "Offered", "InProduction", "Ready", "Completed", "Withdrawn",
  "CancelledLate", "Abandoned", "Disputed", "Resolved",
];

export const ERRORS = {
  1: "InvalidAmount", 2: "InvalidTerms", 3: "OrderNotFound", 4: "WrongStatus",
  5: "TooEarly", 6: "TooLate", 7: "BalanceNotPaid", 8: "BalanceAlreadyPaid",
  9: "NoArbiter", 10: "NotParty", 11: "SameParty",
};

export const XLM = 10_000_000n; // stroops per XLM

export function makePanjar(S, cfg = CONFIG) {
  let specPromise = null;

  async function spec() {
    if (!specPromise) {
      specPromise = S.contract.Client.from({
        contractId: cfg.contractId,
        networkPassphrase: cfg.networkPassphrase,
        rpcUrl: cfg.rpcUrl,
      }).then((c) => c.spec);
    }
    return specPromise;
  }

  async function client(keypair) {
    const opts = {
      contractId: cfg.contractId,
      networkPassphrase: cfg.networkPassphrase,
      rpcUrl: cfg.rpcUrl,
    };
    if (keypair) {
      opts.publicKey = keypair.publicKey();
      Object.assign(opts, S.contract.basicNodeSigner(keypair, cfg.networkPassphrase));
    }
    return new S.contract.Client(await spec(), opts);
  }

  // Contract errors come back as "Error(Contract, #N)" in the simulation diagnostics.
  function contractError(tx, fallback) {
    const text = String(tx?.simulation?.error || fallback || "");
    const m = text.match(/Error\(Contract, #(\d+)\)/);
    if (m) return new Error("Contract rejected: " + (ERRORS[m[1]] || "error #" + m[1]));
    return new Error(text.split("\n")[0] || "Contract call failed");
  }

  function unwrap(result, tx) {
    if (result && typeof result.isErr === "function") {
      if (result.isErr()) throw contractError(tx, result.unwrapErr()?.message);
      return result.unwrap();
    }
    return result;
  }

  /** Sign and submit a state-changing call. Returns { hash, result }. */
  async function send(keypair, method, args = {}) {
    const c = await client(keypair);
    let tx;
    try {
      tx = await c[method](args);
    } catch (e) {
      throw contractError(null, e?.message);
    }
    if (tx.result && typeof tx.result.isErr === "function" && tx.result.isErr()) {
      unwrap(tx.result, tx); // surface the contract error from simulation
    }
    const sent = await tx.signAndSend();
    const hash = sent.sendTransactionResponse?.hash;
    return { hash, result: unwrap(sent.result) };
  }

  /** Read-only call via simulation, no signature needed. */
  async function view(method, args = {}) {
    const c = await client(null);
    let tx;
    try {
      tx = await c[method](args);
    } catch (e) {
      throw contractError(null, e?.message);
    }
    return unwrap(tx.result, tx);
  }

  async function friendbot(address) {
    const r = await fetch(cfg.friendbot + "?addr=" + encodeURIComponent(address));
    if (!r.ok) {
      const body = await r.text();
      if (!/already funded|op_already_exists|createAccountAlreadyExist/i.test(body)) {
        throw new Error("friendbot failed: " + r.status);
      }
    }
  }

  function terms({ buyer, total, dp, advanceBps, productionSecs, reviewSecs, arbiter, specHash, token }) {
    return {
      buyer,
      token: token || cfg.xlmSac,
      total: BigInt(total),
      dp: BigInt(dp),
      advance_bps: Number(advanceBps),
      production_secs: BigInt(productionSecs),
      review_secs: BigInt(reviewSecs),
      arbiter: arbiter || undefined,
      spec_hash: specHash,
    };
  }

  async function sha256(text) {
    const data = new TextEncoder().encode(text);
    const buf = await crypto.subtle.digest("SHA-256", data);
    return toBytes(new Uint8Array(buf));
  }

  // The SDK's spec encoder wants a Buffer for BytesN. Node has one globally; the
  // browser UMD bundle ships its own polyfill, so fall back to a plain Uint8Array.
  function toBytes(u8) {
    return typeof Buffer !== "undefined" ? Buffer.from(u8) : u8;
  }

  return { cfg, client, send, view, friendbot, terms, sha256 };
}

export function fmtXlm(stroops) {
  const v = BigInt(stroops);
  const whole = v / XLM;
  const frac = (v % XLM).toString().padStart(7, "0").replace(/0+$/, "");
  return whole.toString() + (frac ? "." + frac : "") + " XLM";
}

// ---------------------------------------------------------------- judge helpers
// Pure functions shared by the web app and the Node tests (web/test/core.test.mjs).

/** Hex string for a BytesN value, whatever shape the SDK returns it in. */
export function toHex(v) {
  if (v === null || v === undefined) return null;
  let bytes = null;
  if (typeof v === "string") return v.startsWith("0x") ? v : "0x" + v;
  if (v instanceof Uint8Array || Array.isArray(v)) bytes = Array.from(v);
  else if (typeof v === "object") {
    if (v.data && (Array.isArray(v.data) || v.data instanceof Uint8Array)) bytes = Array.from(v.data);
    else {
      const keys = Object.keys(v).filter((k) => /^\d+$/.test(k)).map(Number).sort((a, b) => a - b);
      if (keys.length) bytes = keys.map((k) => v[k]);
    }
  }
  if (!bytes) return String(v);
  return "0x" + bytes.map((b) => Number(b).toString(16).padStart(2, "0")).join("");
}

const STATUS_INDEX = Object.fromEntries(STATUS.map((s, i) => [s, i]));

/** Status as a number whether the SDK returned the enum index or its name. */
export function statusIndex(s) {
  if (typeof s === "number") return s;
  if (typeof s === "bigint") return Number(s);
  if (Array.isArray(s)) return statusIndex(s[0]);
  if (s && typeof s === "object") return statusIndex(s.tag ?? s.name ?? Object.keys(s)[0]);
  return STATUS_INDEX[String(s)] ?? -1;
}

export function statusName(s) {
  return STATUS[statusIndex(s)] ?? String(s);
}

/**
 * Which actions the contract would accept right now, mirroring the checks in lib.rs.
 * Returns { allowed: {act: true|false}, next: act|null, hint: string }.
 * The contract remains the source of truth; this only guides the UI.
 */
export function actionGuide(o, nowSecs) {
  const st = statusIndex(o.status);
  const now = Number(nowSecs);
  const deadline = Number(o.deadline);
  const readyAt = Number(o.ready_at);
  const reviewEnd = readyAt ? readyAt + Number(o.terms.review_secs) : 0;
  const paid = !!o.balance_paid;
  const arbiter = !!o.terms.arbiter;
  const a = {
    fund: st === 0,
    mark_ready: st === 1,
    pay_balance: (st === 1 || st === 2) && !paid,
    confirm: st === 2 && paid,
    cancel_late: st === 1 && now > deadline,
    claim_abandoned: st === 2 && !paid && now > reviewEnd,
    release_after_review: st === 2 && paid && now > reviewEnd,
    dispute: st === 2 && arbiter && now <= reviewEnd,
    resolve: st === 7,
  };
  let next = null;
  let hint = "";
  if (st === 0) {
    next = "fund";
    hint = "Next: the buyer locks the down payment. The material advance goes to the maker immediately.";
  } else if (st === 1) {
    if (now > deadline) {
      next = "cancel_late";
      hint = "The production deadline has passed and the piece is not ready: the buyer can cancel and take the escrow back. The maker may still deliver late.";
    } else {
      next = "mark_ready";
      hint = "Next: the maker marks the piece ready (with a photo hash). To see the late-maker exit, wait until the deadline passes, then the buyer can cancel.";
    }
  } else if (st === 2) {
    const left = Math.max(0, reviewEnd - now);
    if (!paid) {
      if (now > reviewEnd) {
        next = "claim_abandoned";
        hint = "The buyer never paid the balance within the review window: the maker can claim the escrowed down payment.";
      } else {
        next = "pay_balance";
        hint = "Next: the buyer pays the balance. To see the ghost-buyer exit, do not pay and wait " + left + "s for the review window to end; then the maker can claim the DP.";
      }
    } else if (now > reviewEnd) {
      next = "release_after_review";
      hint = "The buyer paid but never confirmed: anyone can now release the escrow to the maker.";
    } else {
      next = "confirm";
      hint = "Next: the buyer confirms and the maker is paid in full." +
        (arbiter ? " Or the buyer disputes and the arbiter splits the escrow." : "");
    }
  } else if (st === 7) {
    next = "resolve";
    hint = "Next: the arbiter splits the escrow (this demo uses 70% maker / 30% buyer).";
  } else {
    hint = "This order is closed (" + statusName(st) + "). Reputation counters are updated. Start a new order to try another outcome.";
  }
  return { allowed: a, next, hint };
}

/** Readable multi-line view of an order for the lookup box. */
export function describeOrder(o) {
  const t = o.terms;
  const ts = (x) => (Number(x) ? new Date(Number(x) * 1000).toISOString().replace(".000Z", "Z") : "—");
  const lines = [
    "Order #" + o.id + " · " + statusName(o.status),
    "Maker:   " + o.maker,
    "Buyer:   " + t.buyer,
    "Arbiter: " + (t.arbiter || "none"),
    "Token:   " + t.token,
    "Total " + fmtXlm(t.total) + " · DP " + fmtXlm(t.dp) + " · material advance " + (t.advance_bps / 100) + "% of DP",
    "In escrow " + fmtXlm(o.escrow) + " · paid to maker " + fmtXlm(o.paid_to_maker) + " · balance paid: " + (o.balance_paid ? "yes" : "no"),
    "Production window " + t.production_secs + "s · review window " + t.review_secs + "s",
    "Created " + ts(o.created_at) + " · funded " + ts(o.funded_at) + " · deadline " + ts(o.deadline) + " · ready " + ts(o.ready_at),
    "Delivered on time: " + (Number(o.ready_at) ? (o.on_time ? "yes" : "no (late)") : "—"),
    "Spec hash:  " + (toHex(t.spec_hash) || "—"),
    "Proof hash: " + (toHex(o.proof_hash) || "—"),
  ];
  return lines.join("\n");
}

/**
 * One-click judge runs. Each plan is the exact sequence of real contract calls for one outcome.
 * `wait` pauses until the named timed action becomes allowed (deadline / review window passed).
 * `role` is which throwaway demo account signs the call.
 */
export const SCENARIO_PLANS = {
  happy: {
    label: "Happy path",
    prod: 60, review: 45, arbiter: true,
    steps: [
      { act: "create_order", role: "maker" },
      { act: "fund", role: "buyer" },
      { act: "mark_ready", role: "maker" },
      { act: "pay_balance", role: "buyer" },
      { act: "confirm", role: "buyer" },
    ],
    endsIn: "Completed",
  },
  late: {
    label: "Late maker",
    prod: 20, review: 45, arbiter: true,
    steps: [
      { act: "create_order", role: "maker" },
      { act: "fund", role: "buyer" },
      { wait: "cancel_late" },
      { act: "cancel_late", role: "buyer" },
    ],
    endsIn: "CancelledLate",
  },
  ghost: {
    label: "Ghost buyer",
    prod: 120, review: 20, arbiter: true,
    steps: [
      { act: "create_order", role: "maker" },
      { act: "fund", role: "buyer" },
      { act: "mark_ready", role: "maker" },
      { wait: "claim_abandoned" },
      { act: "claim_abandoned", role: "maker" },
    ],
    endsIn: "Abandoned",
  },
  dispute: {
    label: "Dispute + arbiter",
    prod: 120, review: 90, arbiter: true,
    steps: [
      { act: "create_order", role: "maker" },
      { act: "fund", role: "buyer" },
      { act: "mark_ready", role: "maker" },
      { act: "pay_balance", role: "buyer" },
      { act: "dispute", role: "buyer" },
      { act: "resolve", role: "arbiter" },
    ],
    endsIn: "Resolved",
  },
};
