import {
  makePanjar, CONFIG, STATUS, fmtXlm, actionGuide, describeOrder, statusIndex, statusName, SCENARIO_PLANS,
} from "./lib/panjar-core.js";

const S = window.StellarSdk;
const P = makePanjar(S, CONFIG);
const $ = (s) => document.querySelector(s);
const acc = { maker: null, buyer: null, arbiter: null };
let orderId = null;
let deadlineTimer = null;
let busyNow = false;

for (const id of ["#cid", "#cid2"]) {
  $(id).textContent = CONFIG.contractId;
  $(id).href = CONFIG.explorer + "/contract/" + CONFIG.contractId;
}

const short = (a) => (a ? a.slice(0, 4) + "…" + a.slice(-4) : "—");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const acctLink = (a) => '<a href="' + CONFIG.explorer + "/account/" + esc(a) + '" target="_blank" rel="noopener" title="' + esc(a) + '">' + short(a) + "</a>";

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

function setBusy(b) {
  busyNow = b;
  document.querySelectorAll("button").forEach((x) => (x.disabled = b));
  if (!b) applyGuide();
}

async function busy(fn) {
  if (busyNow) return;
  setBusy(true);
  try { await fn(); } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    log(msg, null, false);
    // A rejection by the contract is expected behaviour, not an app error.
    if (/^Contract rejected/.test(msg)) console.info("[panjar]", msg);
    else console.error(e);
  } finally { setBusy(false); }
}

// ---------------------------------------------------------------- accounts

async function balance(addr) {
  try {
    const r = await fetch("https://horizon-testnet.stellar.org/accounts/" + addr);
    const j = await r.json();
    const n = (j.balances || []).find((b) => b.asset_type === "native");
    return n ? Number(n.balance).toFixed(2) + " XLM" : "?";
  } catch { return "?"; }
}

async function renderAccounts() {
  if (!acc.maker) return;
  const rows = [];
  for (const role of ["maker", "buyer", "arbiter"]) {
    const pk = acc[role].publicKey();
    rows.push("<div><b>" + role + "</b> " + acctLink(pk) + " · " + (await balance(pk)) + "</div>");
  }
  $("#accounts").innerHTML = rows.join("");
}

$("#btnAccounts").onclick = () => busy(async () => {
  for (const r of Object.keys(acc)) acc[r] = S.Keypair.random();
  log("Funding 3 throwaway accounts with friendbot…");
  await Promise.all(Object.values(acc).map((k) => P.friendbot(k.publicKey())));
  log("Accounts funded");
  await renderAccounts();
  $("#addr").value = acc.maker.publicKey();
  $("#orderForm").classList.remove("hidden");
  $("#scenarios").classList.remove("hidden");
  $("#btnAccounts").textContent = "Create fresh demo accounts";
});

// ---------------------------------------------------------------- scenarios

const SCENARIOS = {
  happy: { prod: 60, review: 45, arb: true, note: "Happy path: fund → mark ready → pay balance → confirm. The maker's on-time score goes up." },
  late: { prod: 20, review: 45, arb: true, note: "Late maker: fund the DP, then do NOT mark ready. When the 20s deadline passes, \"Buyer: cancel (maker late)\" unlocks and the buyer gets the escrow back." },
  ghost: { prod: 120, review: 20, arb: true, note: "Ghost buyer: fund → mark ready, then do NOT pay the balance. When the 20s review window ends, \"Maker: claim DP\" unlocks." },
  dispute: { prod: 120, review: 90, arb: true, note: "Dispute: fund → mark ready → pay balance → \"Buyer: dispute\" → \"Arbiter: split 70/30\"." },
};

document.querySelectorAll("[data-scn]").forEach((b) => {
  b.onclick = () => {
    const s = SCENARIOS[b.dataset.scn];
    const f = $("#orderForm").elements;
    f.prod.value = s.prod;
    f.review.value = s.review;
    f.arb.checked = s.arb;
    $("#scnNote").textContent = s.note;
    document.querySelectorAll("[data-scn]").forEach((x) => x.classList.toggle("active", x === b));
  };
});

// ---------------------------------------------------------------- order flow

function validateForm(f) {
  const total = Number(f.get("total"));
  const dp = Number(f.get("dp"));
  const adv = Number(f.get("adv"));
  const prod = Number(f.get("prod"));
  const review = Number(f.get("review"));
  if (!(total > 0)) return "Total price must be greater than 0.";
  if (!(dp > 0) || dp > total) return "Down payment must be greater than 0 and not more than the total price.";
  if (!(adv >= 0 && adv <= 100)) return "Material advance must be between 0 and 100%.";
  if (!(prod >= 1) || !(review >= 1)) return "Deadline and review window must be at least 1 second.";
  return null;
}

const stroops = (xlm) => BigInt(Math.round(Number(xlm) * 1e7));

$("#orderForm").onsubmit = (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const bad = validateForm(f);
  if (bad) { log(bad, null, false); return; }
  busy(async () => {
    const t = P.terms({
      buyer: acc.buyer.publicKey(),
      total: stroops(f.get("total")),
      dp: stroops(f.get("dp")),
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
    await refreshCount();
  });
};

let currentOrder = null;

function applyGuide() {
  if (!currentOrder || orderId === null) return;
  const g = actionGuide(currentOrder, Math.floor(Date.now() / 1000));
  const showAll = $("#showAll").checked;
  document.querySelectorAll("[data-act]").forEach((btn) => {
    const act = btn.dataset.act;
    btn.classList.remove("next", "na");
    if (act === "new") return;
    const ok = !!g.allowed[act];
    if (!ok) btn.classList.add("na");
    if (act === g.next) btn.classList.add("next");
    btn.disabled = busyNow || (!ok && !showAll);
    btn.title = ok ? "" : "The contract would reject this step right now";
  });
  $("#hint").textContent = g.hint;
}

$("#showAll").onchange = () => applyGuide();

async function refresh() {
  const o = await P.view("get_order", { id: BigInt(orderId) });
  currentOrder = o;
  const st = statusIndex(o.status);
  $("#oid").textContent = "#" + orderId;
  $("#ostatus").textContent = statusName(o.status);
  const now = Math.floor(Date.now() / 1000);
  const dl = Number(o.deadline);
  const rv = Number(o.ready_at) ? Number(o.ready_at) + Number(o.terms.review_secs) : 0;
  const open = st === 1 || st === 2;
  const left = (t) => (!open ? "—" : t ? (t > now ? "in " + (t - now) + "s" : "passed") : "—");
  $("#orderView").innerHTML = [
    ["Total", fmtXlm(o.terms.total)], ["Down payment", fmtXlm(o.terms.dp)],
    ["Advance", (o.terms.advance_bps / 100) + "% of DP"], ["In escrow", fmtXlm(o.escrow)],
    ["Paid to maker", fmtXlm(o.paid_to_maker)], ["Balance paid", o.balance_paid ? "yes" : "no"],
    ["Production deadline", left(dl)], ["Review window ends", left(rv)],
    ["Delivered on time", Number(o.ready_at) ? (o.on_time ? "yes" : "no (late)") : "—"],
    ["Arbiter", o.terms.arbiter ? "yes" : "none"],
  ].map(([k, v]) => "<div><b>" + k + ":</b> " + esc(v) + "</div>").join("");
  applyGuide();
  clearTimeout(deadlineTimer);
  if (open) deadlineTimer = setTimeout(() => { if (!busyNow) refresh().then(applyGuide).catch(() => {}); else deadlineTimer = setTimeout(() => refresh().catch(() => {}), 3000); }, 3000);
  await renderAccounts();
}

const CLOSED = [3, 4, 5, 6, 8];

document.querySelectorAll("[data-act]").forEach((btn) => {
  btn.onclick = () => busy(async () => {
    const act = btn.dataset.act;
    if (act === "new") {
      $("#actions").classList.add("hidden");
      orderId = null;
      currentOrder = null;
      clearTimeout(deadlineTimer);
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
    if (CLOSED.includes(statusIndex(currentOrder.status))) {
      await loadLedger();
      await showReputation(acc.maker.publicKey());
    }
  });
});

// ---------------------------------------------------------------- ledger (read-only)

async function refreshCount() {
  try {
    const n = await P.view("order_count");
    $("#count").textContent = String(n);
    return Number(n);
  } catch {
    $("#count").textContent = "?";
    return 0;
  }
}

async function loadLedger() {
  const body = $("#ledgerBody");
  try {
    const n = await refreshCount();
    const ids = [];
    for (let i = n - 1; i >= Math.max(0, n - 25); i--) ids.push(i);
    const orders = await Promise.all(ids.map((i) => P.view("get_order", { id: BigInt(i) }).catch(() => null)));
    const rows = orders.filter(Boolean).map((o) => {
      const st = statusName(o.status);
      return "<tr><td><button class=\"linkish\" data-oid=\"" + o.id + "\">" + o.id + "</button></td>" +
        "<td><span class=\"pill st-" + esc(st) + "\">" + esc(st) + "</span></td>" +
        "<td>" + acctLink(o.maker) + "</td><td>" + acctLink(o.terms.buyer) + "</td>" +
        "<td>" + esc(fmtXlm(o.terms.total)) + "</td><td>" + esc(fmtXlm(o.terms.dp)) + "</td>" +
        "<td>" + (Number(o.ready_at) ? (o.on_time ? "yes" : "late") : "—") + "</td>" +
        "<td>" + (o.terms.arbiter ? "yes" : "—") + "</td></tr>";
    });
    body.innerHTML = rows.join("") || '<tr><td colspan="8" class="muted">No orders yet.</td></tr>';
    if (n > 25) body.insertAdjacentHTML("beforeend", '<tr><td colspan="8" class="muted">Showing the latest 25 of ' + n + ' orders. Use the order lookup for older ids.</td></tr>');
  } catch (e) {
    body.innerHTML = '<tr><td colspan="8" class="muted">Could not read testnet right now. Try Refresh ledger.</td></tr>';
  }
}

$("#btnLedger").onclick = () => busy(loadLedger);
$("#ledgerBody").onclick = (e) => {
  const b = e.target.closest("[data-oid]");
  if (!b) return;
  $("#lookupId").value = b.dataset.oid;
  busy(() => showOrder(b.dataset.oid)).then(() => $("#lookup-card").scrollIntoView({ behavior: "smooth" }));
};

// ---------------------------------------------------------------- lookup

async function showReputation(a) {
  if (!/^G[A-Z2-7]{55}$/.test(a)) { $("#lookup").textContent = "Enter a valid Stellar account address (starts with G, 56 characters)."; return; }
  const [m, b, score] = await Promise.all([
    P.view("maker_stats", { maker: a }), P.view("buyer_stats", { buyer: a }), P.view("maker_score", { maker: a }),
  ]);
  $("#lookup").textContent =
    "Reputation for " + a + "\n" +
    "As maker: " + m.orders_funded + " funded, " + m.completed + " completed (" + m.completed_on_time + " on time), " + m.cancelled_late +
    " cancelled for lateness, " + m.disputes + " disputes, volume " + fmtXlm(m.volume) +
    "\nOn-time score: " + (score === undefined || score === null ? "no closed jobs yet" : (score / 100).toFixed(1) + "%") +
    "\nAs buyer: " + b.orders_funded + " funded, " + b.completed + " completed, " + b.abandoned + " abandoned, " + b.disputes + " disputes";
}

async function showOrder(id) {
  if (!/^\d+$/.test(String(id))) { $("#lookup").textContent = "Enter a numeric order id."; return; }
  try {
    const o = await P.view("get_order", { id: BigInt(id) });
    $("#lookup").textContent = describeOrder(o);
  } catch (e) {
    if (/OrderNotFound/.test(e.message || "")) { $("#lookup").textContent = "Order #" + id + " does not exist."; return; }
    throw e;
  }
}

$("#btnRep").onclick = () => busy(() => showReputation($("#addr").value.trim()));
$("#btnOrder").onclick = () => busy(() => showOrder($("#lookupId").value.trim()));

refreshCount();
loadLedger();

// ---------------------------------------------------------------- one-click runs

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ensureAccounts() {
  if (acc.maker) return;
  for (const r of Object.keys(acc)) acc[r] = S.Keypair.random();
  log("Funding 3 throwaway accounts with friendbot…");
  await Promise.all(Object.values(acc).map((k) => P.friendbot(k.publicKey())));
  log("Accounts funded");
  await renderAccounts();
  $("#addr").value = acc.maker.publicKey();
  $("#orderForm").classList.remove("hidden");
  $("#scenarios").classList.remove("hidden");
  $("#btnAccounts").textContent = "Create fresh demo accounts";
}

function applyScenario(name) {
  const plan = SCENARIO_PLANS[name];
  const f = $("#orderForm").elements;
  f.prod.value = plan.prod;
  f.review.value = plan.review;
  f.arb.checked = plan.arbiter;
  const chip = document.querySelector('[data-scn="' + name + '"]');
  if (chip) {
    $("#scnNote").textContent = SCENARIOS[name].note;
    document.querySelectorAll("[data-scn]").forEach((x) => x.classList.toggle("active", x === chip));
  }
}

async function createFromForm() {
  const f = new FormData($("#orderForm"));
  const bad = validateForm(f);
  if (bad) throw new Error(bad);
  const t = P.terms({
    buyer: acc.buyer.publicKey(),
    total: stroops(f.get("total")),
    dp: stroops(f.get("dp")),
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
  await refreshCount();
}

async function runAction(act) {
  const btn = document.querySelector('[data-act="' + act + '"]');
  const id = BigInt(orderId);
  const kp = acc[btn.dataset.role];
  const args = { id };
  if (act === "mark_ready") args.proof_hash = await P.sha256("photo-" + Date.now());
  if (act === "dispute") { args.by = kp.publicKey(); args.reason_hash = await P.sha256("dispute-" + Date.now()); }
  if (act === "resolve") args.maker_bps = 7000;
  // Ledger time can trail the browser clock by a few seconds; retry a timed call if the contract says TooEarly.
  for (let attempt = 0; ; attempt++) {
    try {
      const { hash } = await P.send(kp, act, args);
      log(btn.textContent, hash);
      break;
    } catch (e) {
      if (attempt < 8 && /TooEarly/.test(e.message || "")) { await sleep(3000); continue; }
      throw e;
    }
  }
  await refresh();
}

async function waitUntilAllowed(act, label) {
  const started = Date.now();
  while (Date.now() - started < 120000) {
    await refresh();
    const g = actionGuide(currentOrder, Math.floor(Date.now() / 1000));
    if (g.allowed[act]) return;
    $("#runStatus").textContent = label + ": waiting for the on-chain window to pass (" + Math.round((Date.now() - started) / 1000) + "s)…";
    await sleep(2500);
  }
  throw new Error("Timed out waiting for the window before " + act);
}

async function runScenario(name) {
  const plan = SCENARIO_PLANS[name];
  const status = $("#runStatus");
  status.textContent = plan.label + ": creating throwaway testnet accounts…";
  await ensureAccounts();
  applyScenario(name);
  let n = 0;
  const calls = plan.steps.filter((s) => !s.wait).length;
  for (const step of plan.steps) {
    if (step.wait) {
      await waitUntilAllowed(step.wait, plan.label);
      continue;
    }
    n++;
    status.textContent = plan.label + ": step " + n + "/" + calls + " · " + step.act + " (real testnet transaction)…";
    if (step.act === "create_order") await createFromForm();
    else await runAction(step.act);
  }
  const end = statusName(currentOrder.status);
  await loadLedger();
  await showReputation(acc.maker.publicKey());
  const ok = end === plan.endsIn;
  status.textContent = plan.label + (ok ? " finished: order #" + orderId + " is " + end + ". " : " ended in " + end + " (expected " + plan.endsIn + "). ") +
    "The maker's reputation is shown under Look up reputation. Every step above links to Stellar Expert.";
  log(plan.label + " one-click run finished: order #" + orderId + " → " + end, null, ok);
}

document.querySelectorAll("[data-run]").forEach((b) => {
  b.onclick = () => busy(() => runScenario(b.dataset.run));
});
