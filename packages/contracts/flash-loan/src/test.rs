//! Unit tests for the Flash Loan contract.
//!
//! Coverage:
//!   • Lifecycle        (initialize, double-init)
//!   • Fee logic        (default, set_fee, get_fee, ceiling division, boundaries)
//!   • Input guards     (zero amount, negative amount, token mismatch)
//!   • LP shares        (first deposit, multiple depositors, withdraw after fees,
//!                       withdrawing more than owned, admin can't drain others)
//!   • TTL              (instance and per-depositor persistent storage)
//!   • View helpers     (get_pool_info, get_fee, get_shares)
//!
//! Note on flash_loan end-to-end tests
//! ------------------------------------
//! Full flash-loan execution requires a live cross-contract receiver callback.
//! The repayment-invariant and callback tests belong in an integration-test
//! crate (e.g. `tests/flash_loan_integration.rs`).  The unit tests here cover
//! all guard paths that can be exercised without a callback.

use super::*;
use soroban_sdk::{
    testutils::{storage::Instance as _, storage::Persistent as _, Address as _, Ledger},
    token, Address, Bytes, Env,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn setup(env: &Env) -> (Address, FlashLoanContractClient, Address, token::Client, Address) {
    env.mock_all_auths();

    let admin = Address::generate(env);
    let (token_addr, token_client) = make_token(env, &admin);
    // Give admin plenty of tokens to deposit
    token::StellarAssetClient::new(env, &token_addr).mint(&admin, &1_000_000_i128);

    let flash_loan_id = env.register_contract(None, FlashLoanContract);
    let client = FlashLoanContractClient::new(env, &flash_loan_id);
    client.initialize(&admin, &token_addr);

    (flash_loan_id, client, token_addr, token_client, admin)
}

/// Create a fresh depositor pre-funded with `balance` tokens.
fn make_depositor(
    env: &Env,
    token_addr: &Address,
    balance: i128,
    sac_admin: &Address,
) -> Address {
    let depositor = Address::generate(env);
    token::StellarAssetClient::new(env, token_addr).mint(&depositor, &balance);
    let _ = sac_admin; // unused; mint doesn't need it via mock_all_auths
    depositor
}

fn make_token<'a>(env: &'a Env, admin: &Address) -> (Address, token::Client<'a>) {
    let id = env.register_stellar_asset_contract_v2(admin.clone());
    let addr = id.address();
    let client = token::Client::new(env, &addr);
    (addr, client)
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

#[test]
fn test_initialize_sets_token_and_default_fee() {
    let env = Env::default();
    let (_, client, token_addr, _, admin) = setup(&env);

    let info = client.get_pool_info();
    assert_eq!(info.admin, admin);
    assert_eq!(info.token, token_addr);
    assert_eq!(info.fee_bps, DEFAULT_FEE_BPS);
    assert_eq!(info.total_shares, 0);
}

#[test]
#[should_panic(expected = "already initialized")]
fn test_double_initialize_panics() {
    let env = Env::default();
    let (_, client, token_addr, _, admin) = setup(&env);
    client.initialize(&admin, &token_addr);
}

// ---------------------------------------------------------------------------
// Fee management
// ---------------------------------------------------------------------------

#[test]
fn test_default_fee_bps_is_9() {
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    assert_eq!(DEFAULT_FEE_BPS, 9);
    assert_eq!(client.get_pool_info().fee_bps, 9);
}

#[test]
fn test_set_fee_updates_stored_bps() {
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    client.set_fee(&50_i128);
    assert_eq!(client.get_pool_info().fee_bps, 50);
}

#[test]
fn test_set_fee_zero_is_allowed() {
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    client.set_fee(&0_i128);
    assert_eq!(client.get_pool_info().fee_bps, 0);
}

#[test]
fn test_set_fee_10000_is_allowed() {
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    client.set_fee(&10_000_i128);
    assert_eq!(client.get_pool_info().fee_bps, 10_000);
}

#[test]
#[should_panic(expected = "fee_bps must be between 0 and 10000")]
fn test_set_fee_above_10000_panics() {
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    client.set_fee(&10_001_i128);
}

#[test]
#[should_panic(expected = "fee_bps must be between 0 and 10000")]
fn test_set_fee_negative_panics() {
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    client.set_fee(&(-1_i128));
}

// ---------------------------------------------------------------------------
// get_fee – ceiling division
// ---------------------------------------------------------------------------

#[test]
fn test_get_fee_exact_multiple() {
    // 10_000 * 9 / 10_000 = 9.000 – no rounding needed
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    assert_eq!(client.get_fee(&10_000_i128), 9);
}

#[test]
fn test_get_fee_small_amount_rounds_up_to_1() {
    // 1 * 9 = 9; 9 / 10_000 = 0.0009 → ceil = 1
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    assert_eq!(client.get_fee(&1_i128), 1);
}

#[test]
fn test_get_fee_large_amount() {
    // 1_000_000 * 9 / 10_000 = 900 exactly
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    assert_eq!(client.get_fee(&1_000_000_i128), 900);
}

#[test]
fn test_get_fee_zero_bps_returns_zero() {
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    client.set_fee(&0_i128);
    assert_eq!(client.get_fee(&999_999_i128), 0);
}

#[test]
fn test_get_fee_reflects_updated_bps() {
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    // Default: 9 bps → 100_000 * 9 / 10_000 = 90
    assert_eq!(client.get_fee(&100_000_i128), 90);
    // Update to 30 bps → 100_000 * 30 / 10_000 = 300
    client.set_fee(&30_i128);
    assert_eq!(client.get_fee(&100_000_i128), 300);
}

// ---------------------------------------------------------------------------
// Flash loan – input validation guards
// (These fire before any token transfer or callback, so no receiver needed.)
// ---------------------------------------------------------------------------

#[test]
#[should_panic(expected = "amount must be > 0")]
fn test_flash_loan_zero_amount_reverts() {
    let env = Env::default();
    let (_, client, token_addr, _, admin) = setup(&env);
    client.deposit(&admin, &500_000_i128);
    client.flash_loan(&admin, &token_addr, &0_i128, &Bytes::new(&env));
}

#[test]
#[should_panic(expected = "amount must be > 0")]
fn test_flash_loan_negative_amount_reverts() {
    let env = Env::default();
    let (_, client, token_addr, _, admin) = setup(&env);
    client.deposit(&admin, &500_000_i128);
    client.flash_loan(&admin, &token_addr, &(-1_i128), &Bytes::new(&env));
}

#[test]
#[should_panic(expected = "token mismatch")]
fn test_flash_loan_wrong_token_reverts() {
    let env = Env::default();
    let (_, client, _, _, admin) = setup(&env);
    client.deposit(&admin, &500_000_i128);
    let wrong_token = Address::generate(&env);
    client.flash_loan(&admin, &wrong_token, &1_000_i128, &Bytes::new(&env));
}

// ---------------------------------------------------------------------------
// LP shares – deposit
// ---------------------------------------------------------------------------

#[test]
fn test_first_deposit_mints_shares_1_to_1() {
    let env = Env::default();
    let (flash_loan_id, client, _, token_client, admin) = setup(&env);

    client.deposit(&admin, &100_000_i128);

    // Pool holds 100_000 tokens
    assert_eq!(token_client.balance(&flash_loan_id), 100_000);
    // Admin owns 100_000 shares (1:1 on first deposit)
    assert_eq!(client.get_shares(&admin), 100_000);
    assert_eq!(client.get_pool_info().total_shares, 100_000);
}

#[test]
fn test_second_deposit_mints_proportional_shares() {
    let env = Env::default();
    let (flash_loan_id, client, token_addr, token_client, admin) = setup(&env);

    // Admin deposits 100_000 → gets 100_000 shares
    client.deposit(&admin, &100_000_i128);

    // Second depositor deposits 50_000
    // shares = 50_000 * 100_000 / 100_000 = 50_000
    let depositor2 = make_depositor(&env, &token_addr, 200_000, &admin);
    client.deposit(&depositor2, &50_000_i128);

    assert_eq!(token_client.balance(&flash_loan_id), 150_000);
    assert_eq!(client.get_shares(&depositor2), 50_000);
    assert_eq!(client.get_pool_info().total_shares, 150_000);
}

#[test]
fn test_multiple_deposits_by_same_depositor_accumulate_shares() {
    let env = Env::default();
    let (_, client, _, _, admin) = setup(&env);

    client.deposit(&admin, &100_000_i128);
    client.deposit(&admin, &100_000_i128);

    // Second deposit: 100_000 * 100_000 / 100_000 = 100_000 more shares
    assert_eq!(client.get_shares(&admin), 200_000);
    assert_eq!(client.get_pool_info().total_shares, 200_000);
}

#[test]
#[should_panic(expected = "amount must be > 0")]
fn test_deposit_zero_panics() {
    let env = Env::default();
    let (_, client, _, _, admin) = setup(&env);
    client.deposit(&admin, &0_i128);
}

#[test]
#[should_panic(expected = "amount must be > 0")]
fn test_deposit_negative_panics() {
    let env = Env::default();
    let (_, client, _, _, admin) = setup(&env);
    client.deposit(&admin, &(-1_i128));
}

// ---------------------------------------------------------------------------
// LP shares – withdraw
// ---------------------------------------------------------------------------

#[test]
fn test_withdraw_full_position_no_fees() {
    let env = Env::default();
    let (flash_loan_id, client, _, token_client, admin) = setup(&env);

    client.deposit(&admin, &100_000_i128);
    // Redeem all shares
    client.withdraw(&admin, &100_000_i128);

    assert_eq!(token_client.balance(&flash_loan_id), 0);
    assert_eq!(client.get_shares(&admin), 0);
    assert_eq!(client.get_pool_info().total_shares, 0);
}

#[test]
fn test_withdraw_partial_position() {
    let env = Env::default();
    let (flash_loan_id, client, _, token_client, admin) = setup(&env);

    client.deposit(&admin, &100_000_i128);
    // Redeem half
    client.withdraw(&admin, &50_000_i128);

    assert_eq!(token_client.balance(&flash_loan_id), 50_000);
    assert_eq!(client.get_shares(&admin), 50_000);
}

#[test]
#[should_panic(expected = "shares must be > 0")]
fn test_withdraw_zero_shares_panics() {
    let env = Env::default();
    let (_, client, _, _, admin) = setup(&env);
    client.deposit(&admin, &100_000_i128);
    client.withdraw(&admin, &0_i128);
}

#[test]
#[should_panic(expected = "shares must be > 0")]
fn test_withdraw_negative_shares_panics() {
    let env = Env::default();
    let (_, client, _, _, admin) = setup(&env);
    client.deposit(&admin, &100_000_i128);
    client.withdraw(&admin, &(-1_i128));
}

#[test]
#[should_panic(expected = "insufficient shares")]
fn test_withdraw_more_than_owned_panics() {
    let env = Env::default();
    let (_, client, _, _, admin) = setup(&env);
    client.deposit(&admin, &100_000_i128);
    // Try to withdraw more shares than were minted
    client.withdraw(&admin, &100_001_i128);
}

#[test]
#[should_panic(expected = "insufficient shares")]
fn test_withdraw_with_no_deposit_panics() {
    let env = Env::default();
    let (_, client, token_addr, _, admin) = setup(&env);
    // A second address that never deposited tries to withdraw
    let stranger = make_depositor(&env, &token_addr, 0, &admin);
    client.deposit(&admin, &100_000_i128);
    client.withdraw(&stranger, &1_i128);
}

// ---------------------------------------------------------------------------
// LP shares – pro-rata fee accrual
// ---------------------------------------------------------------------------

/// Simulate fee accrual by directly minting tokens into the pool, which is
/// equivalent to what happens when a flash loan fee is repaid.
///
/// Two depositors, equal stakes → each gets half the fees on withdrawal.
#[test]
fn test_two_depositors_share_fees_equally() {
    let env = Env::default();
    let (flash_loan_id, client, token_addr, token_client, admin) = setup(&env);

    // Depositor A: 100_000
    client.deposit(&admin, &100_000_i128);

    // Depositor B: 100_000
    let depositor_b = make_depositor(&env, &token_addr, 100_000, &admin);
    client.deposit(&depositor_b, &100_000_i128);

    // Pool: 200_000 tokens, 200_000 shares
    assert_eq!(token_client.balance(&flash_loan_id), 200_000);
    assert_eq!(client.get_pool_info().total_shares, 200_000);

    // Simulate a fee of 2_000 being deposited into the pool (loan repaid with fee)
    token::StellarAssetClient::new(&env, &token_addr).mint(&flash_loan_id, &2_000_i128);
    // Pool now: 202_000 tokens, 200_000 shares

    // Each depositor owns 100_000 / 200_000 = 50 % of shares
    // Payout = 100_000 * 202_000 / 200_000 = 101_000

    client.withdraw(&admin, &100_000_i128);
    // admin should receive 101_000
    assert_eq!(token_client.balance(&admin), 1_000_000 - 100_000 + 101_000);

    client.withdraw(&depositor_b, &100_000_i128);
    // depositor_b should receive remaining pool balance = 202_000 - 101_000 = 101_000
    assert_eq!(token_client.balance(&depositor_b), 101_000);
}

/// Depositor with larger stake gets proportionally more fees.
#[test]
fn test_unequal_depositors_get_pro_rata_fees() {
    let env = Env::default();
    let (flash_loan_id, client, token_addr, token_client, admin) = setup(&env);

    // Depositor A: 300_000 → 300_000 shares
    client.deposit(&admin, &300_000_i128);

    // Depositor B: 100_000
    // shares = 100_000 * 300_000 / 300_000 = 100_000
    let depositor_b = make_depositor(&env, &token_addr, 100_000, &admin);
    client.deposit(&depositor_b, &100_000_i128);

    // Pool: 400_000 tokens, 400_000 shares
    // A has 75 %, B has 25 %.

    // Simulate 4_000 fee
    token::StellarAssetClient::new(&env, &token_addr).mint(&flash_loan_id, &4_000_i128);
    // Pool: 404_000 tokens

    // A payout = 300_000 * 404_000 / 400_000 = 303_000
    client.withdraw(&admin, &300_000_i128);
    assert_eq!(token_client.balance(&admin), 1_000_000 - 300_000 + 303_000);

    // B payout = remaining = 404_000 - 303_000 = 101_000
    client.withdraw(&depositor_b, &100_000_i128);
    assert_eq!(token_client.balance(&depositor_b), 101_000);
}

/// The pool never pays out more than it holds across multiple withdrawals.
#[test]
fn test_rounding_never_overdrafts_pool() {
    let env = Env::default();
    let (flash_loan_id, client, token_addr, token_client, admin) = setup(&env);

    // Use odd amounts that cause floor rounding
    // A: 1 token, B: 2 tokens → total 3 shares, 3 tokens
    client.deposit(&admin, &1_i128);
    let depositor_b = make_depositor(&env, &token_addr, 2, &admin);
    client.deposit(&depositor_b, &2_i128);

    // Add 1 token fee → pool = 4 tokens, 3 shares
    token::StellarAssetClient::new(&env, &token_addr).mint(&flash_loan_id, &1_i128);

    // A: 1 share → payout = 1 * 4 / 3 = 1 (floor)
    client.withdraw(&admin, &1_i128);
    let pool_after_a = token_client.balance(&flash_loan_id);

    // B: 2 shares → payout = 2 * pool_after_a / 2 = pool_after_a (all remaining)
    client.withdraw(&depositor_b, &2_i128);

    // Pool must be empty (never negative)
    assert_eq!(token_client.balance(&flash_loan_id), 0);
}

// ---------------------------------------------------------------------------
// Admin cannot drain other depositors' funds
// ---------------------------------------------------------------------------

#[test]
#[should_panic(expected = "insufficient shares")]
fn test_admin_cannot_withdraw_other_depositors_funds() {
    let env = Env::default();
    let (_, client, token_addr, _, admin) = setup(&env);

    // A third-party depositor provides liquidity
    let depositor = make_depositor(&env, &token_addr, 500_000, &admin);
    client.deposit(&depositor, &500_000_i128);

    // Admin has zero shares — any attempt to withdraw must fail
    client.withdraw(&admin, &1_i128);
}

// ---------------------------------------------------------------------------
// View helpers
// ---------------------------------------------------------------------------

#[test]
fn test_get_pool_info_reflects_fee_change() {
    let env = Env::default();
    let (_, client, token_addr, _, _) = setup(&env);

    assert_eq!(client.get_pool_info().fee_bps, 9);
    client.set_fee(&25_i128);
    let info = client.get_pool_info();
    assert_eq!(info.fee_bps, 25);
    assert_eq!(info.token, token_addr);
}

#[test]
fn test_get_pool_info_admin_is_set() {
    let env = Env::default();
    let (_, client, _, _, admin) = setup(&env);
    assert_eq!(client.get_pool_info().admin, admin);
}

#[test]
fn test_get_shares_returns_zero_for_non_depositor() {
    let env = Env::default();
    let (_, client, _, _, _) = setup(&env);
    let stranger = Address::generate(&env);
    assert_eq!(client.get_shares(&stranger), 0);
}

#[test]
fn test_get_shares_reflects_deposit_and_withdraw() {
    let env = Env::default();
    let (_, client, _, _, admin) = setup(&env);
    assert_eq!(client.get_shares(&admin), 0);
    client.deposit(&admin, &100_000_i128);
    assert_eq!(client.get_shares(&admin), 100_000);
    client.withdraw(&admin, &40_000_i128);
    assert_eq!(client.get_shares(&admin), 60_000);
}

// ---------------------------------------------------------------------------
// TTL — instance storage survivability and exact boundary behavior
// ---------------------------------------------------------------------------

#[test]
fn test_initialize_extends_instance_ttl() {
    let env = Env::default();
    env.ledger().with_mut(|li| li.sequence_number = 100);
    let (flash_loan_id, _client, _, _, _) = setup(&env);

    let ttl = env.as_contract(&flash_loan_id, || env.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_TTL_EXTEND);
}

#[test]
fn test_instance_ttl_survives_past_initial_threshold_via_set_fee() {
    let env = Env::default();
    env.ledger().with_mut(|li| li.sequence_number = 100);
    let (flash_loan_id, client, _, _, _) = setup(&env);

    env.ledger()
        .with_mut(|li| li.sequence_number = 100 + INSTANCE_TTL_EXTEND - 1);
    client.set_fee(&42_i128);

    let ttl = env.as_contract(&flash_loan_id, || env.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_TTL_EXTEND);
}

#[test]
fn test_instance_ttl_boundary_behavior() {
    let env = Env::default();
    env.ledger().with_mut(|li| li.sequence_number = 100);
    let (flash_loan_id, client, _, _, _) = setup(&env);

    let just_before_threshold = 100 + (INSTANCE_TTL_EXTEND - INSTANCE_TTL_THRESHOLD - 1);
    env.ledger()
        .with_mut(|li| li.sequence_number = just_before_threshold);
    client.set_fee(&1_i128);
    let ttl = env.as_contract(&flash_loan_id, || env.storage().instance().get_ttl());
    assert_eq!(
        ttl,
        INSTANCE_TTL_THRESHOLD + 1,
        "must not re-extend before threshold"
    );

    env.ledger()
        .with_mut(|li| li.sequence_number = just_before_threshold + 1);
    client.set_fee(&2_i128);
    let ttl = env.as_contract(&flash_loan_id, || env.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_TTL_EXTEND, "must re-extend at/past threshold");
}

#[test]
fn test_deposit_and_withdraw_extend_instance_ttl() {
    let env = Env::default();
    env.ledger().with_mut(|li| li.sequence_number = 100);
    let (flash_loan_id, client, _, _, admin) = setup(&env);

    env.ledger()
        .with_mut(|li| li.sequence_number = 100 + INSTANCE_TTL_EXTEND - 1);
    client.deposit(&admin, &1_000_i128);
    let ttl = env.as_contract(&flash_loan_id, || env.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_TTL_EXTEND);

    env.ledger()
        .with_mut(|li| li.sequence_number += INSTANCE_TTL_EXTEND - 1);
    client.withdraw(&admin, &1_000_i128);
    let ttl = env.as_contract(&flash_loan_id, || env.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_TTL_EXTEND);
}

#[test]
fn test_deposit_extends_persistent_ttl() {
    let env = Env::default();
    env.ledger().with_mut(|li| li.sequence_number = 100);
    let (flash_loan_id, client, _, _, admin) = setup(&env);

    client.deposit(&admin, &50_000_i128);

    let key = DataKey::Shares(admin.clone());
    let ttl = env.as_contract(&flash_loan_id, || {
        env.storage().persistent().get_ttl(&key)
    });
    assert_eq!(ttl, DEPOSITOR_TTL_EXTEND);
}
