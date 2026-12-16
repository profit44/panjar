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
