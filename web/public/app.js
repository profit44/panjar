import { makePanjar, CONFIG, STATUS, XLM, fmtXlm } from "./lib/panjar-core.js";

const S = window.StellarSdk;
const P = makePanjar(S, CONFIG);
const $ = (s) => document.querySelector(s);
const acc = { maker: null, buyer: null, arbiter: null };
let orderId = null;
let deadlineTimer = null;

$("#cid").textContent = CONFIG.contractId;
$("#cid").href = CONFIG.explorer + "/contract/" + CONFIG.contractId;
P.view("order_count").then((n) => ($("#count").textContent = String(n))).catch(() => ($("#count").textContent = "?"));

function log(msg, hash, ok = true) {
  const li = document.createElement("li");
  li.className = ok ? "ok" : "bad";
  li.textContent = (ok ? "✔ " : "✖ ") + msg + " ";
  if (hash) {
    const a = document.createElement("a");
    a.href = CONFIG.explorer + "/tx/" + hash;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = hash.slice(0, 10) + "…";
    li.appendChild(a);
  }
  $("#log").prepend(li);
}

async function busy(btn, fn) {
  const all = document.querySelectorAll("button");
  all.forEach((b) => (b.disabled = true));
  try { await fn(); } catch (e) { log(e.message || String(e), null, false); console.error(e); }
  finally { all.forEach((b) => (b.disabled = false)); }
}

async function balance(addr) {
  try {
    const r = await fetch("https://horizon-testnet.stellar.org/accounts/" + addr);
    const j = await r.json();
    const n = j.balances.find((b) => b.asset_type === "native");
    return n ? Number(n.balance).toFixed(2) + " XLM" : "?";
  } catch { return "?"; }
}

async function renderAccounts() {
  const rows = [];
  for (const role of ["maker", "buyer", "arbiter"]) {
    const k = acc[role];
    rows.push("<div><b>" + role + "</b> " + k.publicKey().slice(0, 8) + "…" + k.publicKey().slice(-6) +
      " · " + (await balance(k.publicKey())) + "</div>");
  }
  $("#accounts").innerHTML = rows.join("");
}

$("#btnAccounts").onclick = (e) => busy(e.target, async () => {
  for (const r of Object.keys(acc)) acc[r] = S.Keypair.random();
  log("Funding 3 throwaway accounts with friendbot…");
  await Promise.all(Object.values(acc).map((k) => P.friendbot(k.publicKey())));
  log("Accounts funded");
  await renderAccounts();
  $("#addr").value = acc.maker.publicKey();
  $("#orderForm").classList.remove("hidden");
});

$("#orderForm").onsubmit = (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  busy(null, async () => {
    const t = P.terms({
      buyer: acc.buyer.publicKey(),
      total: BigInt(Math.round(Number(f.get("total")) * 1e7)),
      dp: BigInt(Math.round(Number(f.get("dp")) * 1e7)),
      advanceBps: Math.round(Number(f.get("adv")) * 100),
      productionSecs: Number(f.get("prod")),
      reviewSecs: Number(f.get("review")),
      arbiter: f.get("arb") ? acc.arbiter.publicKey() : null,
      specHash: await P.sha256(String(f.get("item"))),
    });
    const { hash, result } = await P.send(acc.maker, "create_order", { maker: acc.maker.publicKey(), terms: t });
    orderId = result;
    log("Order #" + orderId + " created by maker", hash);
    $("#actions").classList.remove("hidden");
    $("#lookupId").value = String(orderId);
    await refresh();
  });
};

async function refresh() {
  const o = await P.view("get_order", { id: BigInt(orderId) });
  $("#oid").textContent = "#" + orderId;
  $("#ostatus").textContent = STATUS[o.status];
  const now = Math.floor(Date.now() / 1000);
  const dl = Number(o.deadline);
  const rv = Number(o.ready_at) ? Number(o.ready_at) + Number(o.terms.review_secs) : 0;
  const open = o.status === 1 || o.status === 2;
  const left = (t) => (!open ? "—" : t ? (t > now ? "in " + (t - now) + "s" : "passed") : "—");
  $("#orderView").innerHTML = [
    ["Total", fmtXlm(o.terms.total)], ["Down payment", fmtXlm(o.terms.dp)],
    ["Advance", (o.terms.advance_bps / 100) + "% of DP"], ["In escrow", fmtXlm(o.escrow)],
    ["Paid to maker", fmtXlm(o.paid_to_maker)], ["Balance paid", o.balance_paid ? "yes" : "no"],
    ["Production deadline", left(dl)], ["Review window ends", left(rv)],
    ["Delivered on time", Number(o.ready_at) ? (o.on_time ? "yes" : "no (late)") : "—"],
    ["Arbiter", o.terms.arbiter ? "yes" : "none"],
  ].map(([k, v]) => "<div><b>" + k + ":</b> " + v + "</div>").join("");
  clearTimeout(deadlineTimer);
  if ([1, 2].includes(o.status)) deadlineTimer = setTimeout(() => refresh().catch(() => {}), 5000);
  await renderAccounts();
}

document.querySelectorAll("[data-act]").forEach((btn) => {
  btn.onclick = () => busy(btn, async () => {
    const act = btn.dataset.act;
    if (act === "new") {
      $("#actions").classList.add("hidden");
      orderId = null;
      return;
    }
    const id = BigInt(orderId);
    const kp = acc[btn.dataset.role];
    const args = { id };
    if (act === "mark_ready") args.proof_hash = await P.sha256("photo-" + Date.now());
    if (act === "dispute") { args.by = kp.publicKey(); args.reason_hash = await P.sha256("dispute-" + Date.now()); }
    if (act === "resolve") args.maker_bps = 7000;
    const { hash } = await P.send(kp, act, args);
    log(btn.textContent, hash);
    await refresh();
  });
});

$("#btnRep").onclick = (e) => busy(e.target, async () => {
  const a = $("#addr").value.trim();
  const [m, b, score] = await Promise.all([
    P.view("maker_stats", { maker: a }), P.view("buyer_stats", { buyer: a }), P.view("maker_score", { maker: a }),
  ]);
  $("#lookup").textContent =
    "As maker: " + m.completed + " completed (" + m.completed_on_time + " on time), " + m.cancelled_late +
    " cancelled for lateness, " + m.disputes + " disputes, volume " + fmtXlm(m.volume) +
    "\nOn-time score: " + (score === undefined || score === null ? "no closed jobs yet" : (score / 100).toFixed(1) + "%") +
    "\nAs buyer: " + b.orders_funded + " funded, " + b.completed + " completed, " + b.abandoned + " abandoned, " + b.disputes + " disputes";
});

$("#btnOrder").onclick = (e) => busy(e.target, async () => {
  const o = await P.view("get_order", { id: BigInt($("#lookupId").value) });
  $("#lookup").textContent = JSON.stringify(o, (k, v) =>
    typeof v === "bigint" ? v.toString() : v && v.type === "Buffer" ? "0x" + v.data.map((x) => x.toString(16).padStart(2, "0")).join("") :
    k === "status" ? STATUS[v] : v, 2);
});
