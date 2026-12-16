#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env,
};

const DAY: u64 = 24 * 3600;

struct Setup<'a> {
    env: Env,
    c: PanjarClient<'a>,
    tk: TokenClient<'a>,
    maker: Address,
    buyer: Address,
    arbiter: Address,
}

fn setup() -> Setup<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000_000);
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let maker = Address::generate(&env);
    let buyer = Address::generate(&env);
    let arbiter = Address::generate(&env);
    StellarAssetClient::new(&env, &sac.address()).mint(&buyer, &10_000);
    let id = env.register(Panjar, ());
    let c = PanjarClient::new(&env, &id);
    let tk = TokenClient::new(&env, &sac.address());
    Setup {
        env,
        c,
        tk,
        maker,
        buyer,
        arbiter,
    }
}

fn terms(s: &Setup, arbiter: bool) -> Terms {
    Terms {
        buyer: s.buyer.clone(),
        token: s.tk.address.clone(),
        total: 1_000,
        dp: 500,
        advance_bps: 4_000, // 40% of DP = 200 released for materials
        production_secs: 14 * DAY,
        review_secs: 3 * DAY,
        arbiter: if arbiter {
            Some(s.arbiter.clone())
        } else {
            None
        },
        spec_hash: BytesN::from_array(&s.env, &[7; 32]),
    }
}

fn proof(s: &Setup) -> BytesN<32> {
    BytesN::from_array(&s.env, &[9; 32])
}

fn warp(s: &Setup, secs: u64) {
    let t = s.env.ledger().timestamp();
    s.env.ledger().set_timestamp(t + secs);
}

#[test]
fn happy_path_on_time() {
    let s = setup();
    let id = s.c.create_order(&s.maker, &terms(&s, false));
    assert_eq!(id, 0);
    assert_eq!(s.c.order_count(), 1);

    s.c.fund(&id);
    assert_eq!(s.tk.balance(&s.maker), 200);
    assert_eq!(s.tk.balance(&s.c.address), 300);
    assert_eq!(s.c.get_order(&id).status, Status::InProduction);

    warp(&s, 10 * DAY);
    s.c.mark_ready(&id, &proof(&s));
    s.c.pay_balance(&id);
    assert_eq!(s.tk.balance(&s.c.address), 800);
    s.c.confirm(&id);

    assert_eq!(s.tk.balance(&s.maker), 1_000);
    assert_eq!(s.tk.balance(&s.buyer), 9_000);
    assert_eq!(s.tk.balance(&s.c.address), 0);
    let o = s.c.get_order(&id);
    assert_eq!(o.status, Status::Completed);
    assert!(o.on_time);
    let ms = s.c.maker_stats(&s.maker);
    assert_eq!(
        (ms.completed, ms.completed_on_time, ms.volume),
        (1, 1, 1_000)
    );
    assert_eq!(s.c.maker_score(&s.maker), Some(10_000));
    assert_eq!(s.c.buyer_stats(&s.buyer).completed, 1);
}

#[test]
fn late_maker_buyer_cancels_and_gets_escrow_back() {
    let s = setup();
    let id = s.c.create_order(&s.maker, &terms(&s, false));
    s.c.fund(&id);
    s.c.pay_balance(&id); // buyer paid everything early
    assert_eq!(s.c.try_cancel_late(&id), Err(Ok(Error::TooEarly)));
    warp(&s, 15 * DAY);
    s.c.cancel_late(&id);
    // buyer loses only the agreed material advance
    assert_eq!(s.tk.balance(&s.buyer), 9_800);
    assert_eq!(s.tk.balance(&s.maker), 200);
    assert_eq!(s.c.get_order(&id).status, Status::CancelledLate);
    assert_eq!(s.c.maker_stats(&s.maker).cancelled_late, 1);
    assert_eq!(s.c.maker_score(&s.maker), Some(0));
}

#[test]
fn late_but_delivered_counts_as_late() {
    let s = setup();
    let id = s.c.create_order(&s.maker, &terms(&s, false));
    s.c.fund(&id);
    warp(&s, 20 * DAY);
    s.c.mark_ready(&id, &proof(&s));
    s.c.pay_balance(&id);
    s.c.confirm(&id);
    assert!(!s.c.get_order(&id).on_time);
    assert_eq!(s.c.maker_score(&s.maker), Some(0));
}

#[test]
fn ghost_buyer_maker_keeps_dp() {
    let s = setup();
    let id = s.c.create_order(&s.maker, &terms(&s, false));
    s.c.fund(&id);
    s.c.mark_ready(&id, &proof(&s));
    assert_eq!(s.c.try_claim_abandoned(&id), Err(Ok(Error::TooEarly)));
    warp(&s, 3 * DAY + 1);
    s.c.claim_abandoned(&id);
    assert_eq!(s.tk.balance(&s.maker), 500);
    assert_eq!(s.c.get_order(&id).status, Status::Abandoned);
    assert_eq!(s.c.buyer_stats(&s.buyer).abandoned, 1);
}

#[test]
fn silent_buyer_after_paying_auto_release() {
    let s = setup();
    let id = s.c.create_order(&s.maker, &terms(&s, false));
    s.c.fund(&id);
    s.c.mark_ready(&id, &proof(&s));
    s.c.pay_balance(&id);
    assert_eq!(s.c.try_release_after_review(&id), Err(Ok(Error::TooEarly)));
    warp(&s, 3 * DAY + 1);
    s.c.release_after_review(&id);
    assert_eq!(s.tk.balance(&s.maker), 1_000);
    assert_eq!(s.c.get_order(&id).status, Status::Completed);
}

#[test]
fn confirm_requires_balance() {
    let s = setup();
    let id = s.c.create_order(&s.maker, &terms(&s, false));
    s.c.fund(&id);
    s.c.mark_ready(&id, &proof(&s));
    assert_eq!(s.c.try_confirm(&id), Err(Ok(Error::BalanceNotPaid)));
    s.c.pay_balance(&id);
    assert_eq!(s.c.try_pay_balance(&id), Err(Ok(Error::BalanceAlreadyPaid)));
}

#[test]
fn dispute_and_arbiter_split() {
    let s = setup();
    let id = s.c.create_order(&s.maker, &terms(&s, true));
    s.c.fund(&id);
    s.c.mark_ready(&id, &proof(&s));
    s.c.pay_balance(&id);
    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.c.try_dispute(&id, &stranger, &proof(&s)),
        Err(Ok(Error::NotParty))
    );
    s.c.dispute(&id, &s.buyer, &proof(&s));
    // frozen: no auto release, no confirm
    warp(&s, 30 * DAY);
    assert_eq!(
        s.c.try_release_after_review(&id),
        Err(Ok(Error::WrongStatus))
    );
    s.c.resolve(&id, &5_000); // escrow 800 -> 400 / 400
    assert_eq!(s.tk.balance(&s.maker), 600);
    assert_eq!(s.tk.balance(&s.buyer), 9_400);
    assert_eq!(s.c.get_order(&id).status, Status::Resolved);
    assert_eq!(s.c.maker_stats(&s.maker).disputes, 1);
}

#[test]
fn dispute_needs_arbiter_and_window() {
    let s = setup();
    let id = s.c.create_order(&s.maker, &terms(&s, false));
    s.c.fund(&id);
    s.c.mark_ready(&id, &proof(&s));
    assert_eq!(
        s.c.try_dispute(&id, &s.buyer, &proof(&s)),
        Err(Ok(Error::NoArbiter))
    );
    let id2 = s.c.create_order(&s.maker, &terms(&s, true));
    s.c.fund(&id2);
    s.c.mark_ready(&id2, &proof(&s));
    warp(&s, 4 * DAY);
    assert_eq!(
        s.c.try_dispute(&id2, &s.maker, &proof(&s)),
        Err(Ok(Error::TooLate))
    );
}

#[test]
fn withdraw_unfunded_offer() {
    let s = setup();
    let id = s.c.create_order(&s.maker, &terms(&s, false));
    s.c.withdraw_offer(&id);
    assert_eq!(s.c.get_order(&id).status, Status::Withdrawn);
    assert_eq!(s.c.try_fund(&id), Err(Ok(Error::WrongStatus)));
}

#[test]
fn rejects_bad_terms() {
    let s = setup();
    let mut t = terms(&s, false);
    t.dp = 2_000;
    assert_eq!(
        s.c.try_create_order(&s.maker, &t),
        Err(Ok(Error::InvalidAmount))
    );
    let mut t = terms(&s, false);
    t.advance_bps = 10_001;
    assert_eq!(
        s.c.try_create_order(&s.maker, &t),
        Err(Ok(Error::InvalidTerms))
    );
    let mut t = terms(&s, false);
    t.buyer = s.maker.clone();
    assert_eq!(
        s.c.try_create_order(&s.maker, &t),
        Err(Ok(Error::SameParty))
    );
    let mut t = terms(&s, false);
    t.arbiter = Some(s.buyer.clone());
    assert_eq!(
        s.c.try_create_order(&s.maker, &t),
        Err(Ok(Error::SameParty))
    );
    assert_eq!(s.c.try_get_order(&99), Err(Ok(Error::OrderNotFound)));
}

#[test]
fn only_buyer_can_fund() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let maker = Address::generate(&env);
    let buyer = Address::generate(&env);
    let id = env.register(Panjar, ());
    let c = PanjarClient::new(&env, &id);
    let t = Terms {
        buyer: buyer.clone(),
        token: sac.address(),
        total: 100,
        dp: 50,
        advance_bps: 0,
        production_secs: DAY,
        review_secs: DAY,
        arbiter: None,
        spec_hash: BytesN::from_array(&env, &[1; 32]),
    };
    // no auth mocked at all: creating requires the maker's signature
    assert!(c.try_create_order(&maker, &t).is_err());
    env.mock_all_auths();
    let oid = c.create_order(&maker, &t);
    assert_eq!(
        env.auths()[0].0,
        maker,
        "create_order must be authorised by the maker"
    );
    StellarAssetClient::new(&env, &sac.address()).mint(&buyer, &100);
    c.fund(&oid);
    assert_eq!(
        env.auths()[0].0,
        buyer,
        "fund must be authorised by the buyer"
    );
}
