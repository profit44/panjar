#![no_std]
//! # Panjar — down-payment escrow with portable reputation for made-to-order work
//!
//! A maker (furniture workshop, tailor, carpenter, freelancer…) publishes an order.
//! The buyer locks the down payment ("panjar"/"DP") in this contract. A part of it,
//! agreed up front, is released to the maker as a *material advance*; the rest stays
//! in escrow until the job is done. Every rule that usually lives in a WhatsApp chat
//! is enforced on-chain:
//!
//! * maker misses the production deadline  -> buyer can cancel and get the escrow back
//! * buyer ghosts after the piece is ready  -> maker keeps the escrowed DP
//! * buyer paid but never confirms          -> funds auto-release after the review window
//! * both disagree                          -> the arbiter named in the order splits escrow
//!
//! Every finished order updates public, per-address reputation counters, so a maker's
//! on-time record follows them to any app that reads this contract.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN, Env,
};

const BPS: i128 = 10_000;
const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 120 * DAY_LEDGERS;
/// Upper bounds keep orders sane and stop accidental "forever" locks.
const MAX_PRODUCTION_SECS: u64 = 365 * 24 * 3600;
const MAX_REVIEW_SECS: u64 = 60 * 24 * 3600;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    InvalidTerms = 2,
    OrderNotFound = 3,
    WrongStatus = 4,
    TooEarly = 5,
    TooLate = 6,
    BalanceNotPaid = 7,
    BalanceAlreadyPaid = 8,
    NoArbiter = 9,
    NotParty = 10,
    SameParty = 11,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    /// Created by the maker, waiting for the buyer's down payment.
    Offered = 0,
    /// DP locked, maker is producing.
    InProduction = 1,
    /// Maker says the piece is ready (proof hash attached).
    Ready = 2,
    /// Buyer confirmed or review window passed; maker paid in full.
    Completed = 3,
    /// Maker withdrew the offer before it was funded.
    Withdrawn = 4,
    /// Maker missed the deadline; buyer took the escrow back.
    CancelledLate = 5,
    /// Buyer never paid the balance; maker kept the escrowed DP.
    Abandoned = 6,
    /// One side raised a dispute; waiting for the arbiter.
    Disputed = 7,
    /// Arbiter split the escrow.
    Resolved = 8,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub buyer: Address,
    pub token: Address,
    /// Full price of the job.
    pub total: i128,
    /// Down payment the buyer locks to start the job (0 < dp <= total).
    pub dp: i128,
    /// Share of the DP (basis points) released to the maker at funding for materials.
    pub advance_bps: u32,
    /// Seconds the maker has, from funding, to mark the piece ready.
    pub production_secs: u64,
    /// Seconds the buyer has, after "ready", to pay the balance / confirm / dispute.
    pub review_secs: u64,
    /// Optional neutral party that can settle disputes.
    pub arbiter: Option<Address>,
    /// Hash of the off-chain spec (drawing, size, wood type, photos…).
    pub spec_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub id: u64,
    pub maker: Address,
    pub terms: Terms,
    pub status: Status,
    /// Tokens currently held by the contract for this order.
    pub escrow: i128,
    /// Tokens already paid out to the maker.
    pub paid_to_maker: i128,
    pub balance_paid: bool,
    pub created_at: u64,
    pub funded_at: u64,
    pub deadline: u64,
    pub ready_at: u64,
    pub on_time: bool,
    pub proof_hash: Option<BytesN<32>>,
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct MakerStats {
    pub orders_funded: u32,
    pub completed: u32,
    pub completed_on_time: u32,
    pub cancelled_late: u32,
    pub disputes: u32,
    pub volume: i128,
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct BuyerStats {
    pub orders_funded: u32,
    pub completed: u32,
    pub abandoned: u32,
    pub disputes: u32,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    NextId,
    Order(u64),
    Maker(Address),
    Buyer(Address),
}

// ---------------------------------------------------------------- events

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderCreated {
    #[topic]
    pub id: u64,
    #[topic]
    pub maker: Address,
    pub buyer: Address,
    pub total: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderFunded {
    #[topic]
    pub id: u64,
    pub dp: i128,
    pub advance: i128,
    pub deadline: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderReady {
    #[topic]
    pub id: u64,
    pub on_time: bool,
    pub proof_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BalancePaid {
    #[topic]
    pub id: u64,
    pub amount: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OrderClosed {
    #[topic]
    pub id: u64,
    pub status: Status,
    pub to_maker: i128,
    pub to_buyer: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DisputeRaised {
    #[topic]
    pub id: u64,
    pub by: Address,
    pub reason_hash: BytesN<32>,
}

// ---------------------------------------------------------------- contract

#[contract]
pub struct Panjar;

#[contractimpl]
impl Panjar {
    /// Maker publishes an order for one buyer. Nothing moves yet.
    pub fn create_order(env: Env, maker: Address, terms: Terms) -> Result<u64, Error> {
        maker.require_auth();
        if terms.total <= 0 || terms.dp <= 0 || terms.dp > terms.total {
            return Err(Error::InvalidAmount);
        }
        if terms.advance_bps > 10_000
            || terms.production_secs == 0
            || terms.production_secs > MAX_PRODUCTION_SECS
            || terms.review_secs == 0
            || terms.review_secs > MAX_REVIEW_SECS
        {
            return Err(Error::InvalidTerms);
        }
        if terms.buyer == maker {
            return Err(Error::SameParty);
        }
        if let Some(a) = &terms.arbiter {
            if *a == maker || *a == terms.buyer {
                return Err(Error::SameParty);
            }
        }

        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(0);
        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);

        let order = Order {
            id,
            maker: maker.clone(),
            terms: terms.clone(),
            status: Status::Offered,
            escrow: 0,
            paid_to_maker: 0,
            balance_paid: false,
            created_at: env.ledger().timestamp(),
            funded_at: 0,
            deadline: 0,
            ready_at: 0,
            on_time: false,
            proof_hash: None,
        };
        save(&env, &order);
        OrderCreated {
            id,
            maker,
            buyer: terms.buyer,
            total: terms.total,
        }
        .publish(&env);
        Ok(id)
    }

    /// Maker withdraws an offer that was never funded.
    pub fn withdraw_offer(env: Env, id: u64) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        o.maker.require_auth();
        expect(&o, Status::Offered)?;
        o.status = Status::Withdrawn;
        save(&env, &o);
        OrderClosed {
            id,
            status: o.status,
            to_maker: 0,
            to_buyer: 0,
        }
        .publish(&env);
        Ok(())
    }

    /// Buyer locks the down payment. The agreed material advance goes to the maker now,
    /// the rest stays in escrow. Starts the production clock.
    pub fn fund(env: Env, id: u64) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        o.terms.buyer.require_auth();
        expect(&o, Status::Offered)?;

        let tk = token::Client::new(&env, &o.terms.token);
        let me = env.current_contract_address();
        tk.transfer(&o.terms.buyer, &me, &o.terms.dp);

        let advance = o.terms.dp * (o.terms.advance_bps as i128) / BPS;
        if advance > 0 {
            tk.transfer(&me, &o.maker, &advance);
        }
        let now = env.ledger().timestamp();
        o.escrow = o.terms.dp - advance;
        o.paid_to_maker = advance;
        o.funded_at = now;
        o.deadline = now + o.terms.production_secs;
        o.status = Status::InProduction;
        save(&env, &o);

        update_maker(&env, &o.maker, |s| s.orders_funded += 1);
        update_buyer(&env, &o.terms.buyer, |s| s.orders_funded += 1);
        OrderFunded {
            id,
            dp: o.terms.dp,
            advance,
            deadline: o.deadline,
        }
        .publish(&env);
        Ok(())
    }

    /// Maker marks the piece as ready and attaches a hash of the proof (photos, video).
    /// Allowed after the deadline too, as long as the buyer has not cancelled yet,
    /// but it is then recorded as late.
    pub fn mark_ready(env: Env, id: u64, proof_hash: BytesN<32>) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        o.maker.require_auth();
        expect(&o, Status::InProduction)?;
        let now = env.ledger().timestamp();
        o.ready_at = now;
        o.on_time = now <= o.deadline;
        o.proof_hash = Some(proof_hash.clone());
        o.status = Status::Ready;
        save(&env, &o);
        OrderReady {
            id,
            on_time: o.on_time,
            proof_hash,
        }
        .publish(&env);
        Ok(())
    }

    /// Buyer pays the remaining balance (total - dp) into escrow. Can be done any time
    /// while the order is in production or ready.
    pub fn pay_balance(env: Env, id: u64) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        o.terms.buyer.require_auth();
        if o.status != Status::InProduction && o.status != Status::Ready {
            return Err(Error::WrongStatus);
        }
        if o.balance_paid {
            return Err(Error::BalanceAlreadyPaid);
        }
        let rest = o.terms.total - o.terms.dp;
        if rest > 0 {
            token::Client::new(&env, &o.terms.token).transfer(
                &o.terms.buyer,
                env.current_contract_address(),
                &rest,
            );
        }
        o.escrow += rest;
        o.balance_paid = true;
        save(&env, &o);
        BalancePaid { id, amount: rest }.publish(&env);
        Ok(())
    }

    /// Buyer received the piece and is happy: everything in escrow goes to the maker.
    pub fn confirm(env: Env, id: u64) -> Result<(), Error> {
        let o = load(&env, id)?;
        o.terms.buyer.require_auth();
        expect(&o, Status::Ready)?;
        if !o.balance_paid {
            return Err(Error::BalanceNotPaid);
        }
        complete(&env, o);
        Ok(())
    }

    /// Anti-ghosting, part 1: the buyer paid in full but stayed silent for the whole
    /// review window. Anyone may trigger the release to the maker.
    pub fn release_after_review(env: Env, id: u64) -> Result<(), Error> {
        let o = load(&env, id)?;
        expect(&o, Status::Ready)?;
        if !o.balance_paid {
            return Err(Error::BalanceNotPaid);
        }
        if env.ledger().timestamp() <= o.ready_at + o.terms.review_secs {
            return Err(Error::TooEarly);
        }
        complete(&env, o);
        Ok(())
    }

    /// Anti-ghosting, part 2: the piece is ready but the buyer never paid the balance
    /// within the review window. The maker keeps the escrowed DP and the order closes.
    pub fn claim_abandoned(env: Env, id: u64) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        o.maker.require_auth();
        expect(&o, Status::Ready)?;
        if o.balance_paid {
            return Err(Error::BalanceAlreadyPaid);
        }
        if env.ledger().timestamp() <= o.ready_at + o.terms.review_secs {
            return Err(Error::TooEarly);
        }
        let amount = o.escrow;
        pay(&env, &o.terms.token, &o.maker, amount);
        o.paid_to_maker += amount;
        o.escrow = 0;
        o.status = Status::Abandoned;
        save(&env, &o);
        update_buyer(&env, &o.terms.buyer, |s| s.abandoned += 1);
        OrderClosed {
            id,
            status: o.status,
            to_maker: amount,
            to_buyer: 0,
        }
        .publish(&env);
        Ok(())
    }

    /// Maker protection ends at the deadline: if the piece is still not ready, the buyer
    /// cancels and gets back everything in escrow (DP minus the advance, plus any balance).
    pub fn cancel_late(env: Env, id: u64) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        o.terms.buyer.require_auth();
        expect(&o, Status::InProduction)?;
        if env.ledger().timestamp() <= o.deadline {
            return Err(Error::TooEarly);
        }
        let amount = o.escrow;
        pay(&env, &o.terms.token, &o.terms.buyer, amount);
        o.escrow = 0;
        o.status = Status::CancelledLate;
        save(&env, &o);
        update_maker(&env, &o.maker, |s| s.cancelled_late += 1);
        OrderClosed {
            id,
            status: o.status,
            to_maker: 0,
            to_buyer: amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Either party freezes the order for the arbiter. Only possible when an arbiter was
    /// named in the terms, and only once the piece is claimed ready, before the review
    /// window ends.
    pub fn dispute(env: Env, id: u64, by: Address, reason_hash: BytesN<32>) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        by.require_auth();
        if by != o.maker && by != o.terms.buyer {
            return Err(Error::NotParty);
        }
        if o.terms.arbiter.is_none() {
            return Err(Error::NoArbiter);
        }
        expect(&o, Status::Ready)?;
        if env.ledger().timestamp() > o.ready_at + o.terms.review_secs {
            return Err(Error::TooLate);
        }
        o.status = Status::Disputed;
        save(&env, &o);
        update_maker(&env, &o.maker, |s| s.disputes += 1);
        update_buyer(&env, &o.terms.buyer, |s| s.disputes += 1);
        DisputeRaised {
            id,
            by,
            reason_hash,
        }
        .publish(&env);
        Ok(())
    }

    /// Arbiter splits the escrow: maker_bps to the maker, the rest back to the buyer.
    pub fn resolve(env: Env, id: u64, maker_bps: u32) -> Result<(), Error> {
        let mut o = load(&env, id)?;
        let arbiter = o.terms.arbiter.clone().ok_or(Error::NoArbiter)?;
        arbiter.require_auth();
        expect(&o, Status::Disputed)?;
        if maker_bps > 10_000 {
            return Err(Error::InvalidTerms);
        }
        let to_maker = o.escrow * (maker_bps as i128) / BPS;
        let to_buyer = o.escrow - to_maker;
        pay(&env, &o.terms.token, &o.maker, to_maker);
        pay(&env, &o.terms.token, &o.terms.buyer, to_buyer);
        o.paid_to_maker += to_maker;
        o.escrow = 0;
        o.status = Status::Resolved;
        save(&env, &o);
        if to_maker > 0 {
            update_maker(&env, &o.maker, |s| s.volume += to_maker);
        }
        OrderClosed {
            id,
            status: o.status,
            to_maker,
            to_buyer,
        }
        .publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------ views

    pub fn get_order(env: Env, id: u64) -> Result<Order, Error> {
        load(&env, id)
    }

    pub fn order_count(env: Env) -> u64 {
        env.storage().instance().get(&DataKey::NextId).unwrap_or(0)
    }

    pub fn maker_stats(env: Env, maker: Address) -> MakerStats {
        env.storage()
            .persistent()
            .get(&DataKey::Maker(maker))
            .unwrap_or_default()
    }

    pub fn buyer_stats(env: Env, buyer: Address) -> BuyerStats {
        env.storage()
            .persistent()
            .get(&DataKey::Buyer(buyer))
            .unwrap_or_default()
    }

    /// On-time completion rate in basis points, or None if the maker has no closed jobs.
    /// Closed jobs = completed + cancelled for lateness.
    pub fn maker_score(env: Env, maker: Address) -> Option<u32> {
        let s = Self::maker_stats(env, maker);
        let closed = s.completed + s.cancelled_late;
        if closed == 0 {
            return None;
        }
        Some(((s.completed_on_time as u64) * 10_000 / (closed as u64)) as u32)
    }
}

// ---------------------------------------------------------------- helpers

fn load(env: &Env, id: u64) -> Result<Order, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Order(id))
        .ok_or(Error::OrderNotFound)
}

fn save(env: &Env, o: &Order) {
    let key = DataKey::Order(o.id);
    env.storage().persistent().set(&key, o);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

fn expect(o: &Order, s: Status) -> Result<(), Error> {
    if o.status == s {
        Ok(())
    } else {
        Err(Error::WrongStatus)
    }
}

fn pay(env: &Env, token_id: &Address, to: &Address, amount: i128) {
    if amount > 0 {
        token::Client::new(env, token_id).transfer(&env.current_contract_address(), to, &amount);
    }
}

fn complete(env: &Env, mut o: Order) {
    let amount = o.escrow;
    pay(env, &o.terms.token, &o.maker, amount);
    o.paid_to_maker += amount;
    o.escrow = 0;
    o.status = Status::Completed;
    save(env, &o);
    let on_time = o.on_time;
    let volume = o.paid_to_maker;
    update_maker(env, &o.maker, |s| {
        s.completed += 1;
        if on_time {
            s.completed_on_time += 1;
        }
        s.volume += volume;
    });
    update_buyer(env, &o.terms.buyer, |s| s.completed += 1);
    OrderClosed {
        id: o.id,
        status: o.status,
        to_maker: amount,
        to_buyer: 0,
    }
    .publish(env);
}

fn update_maker(env: &Env, who: &Address, f: impl FnOnce(&mut MakerStats)) {
    let key = DataKey::Maker(who.clone());
    let mut s: MakerStats = env.storage().persistent().get(&key).unwrap_or_default();
    f(&mut s);
    env.storage().persistent().set(&key, &s);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

fn update_buyer(env: &Env, who: &Address, f: impl FnOnce(&mut BuyerStats)) {
    let key = DataKey::Buyer(who.clone());
    let mut s: BuyerStats = env.storage().persistent().get(&key).unwrap_or_default();
    f(&mut s);
    env.storage().persistent().set(&key, &s);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
}

mod test;
