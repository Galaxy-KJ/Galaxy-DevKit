//! Flash Loan Soroban Contract for Galaxy DevKit
//!
//! Allows borrowing any amount of assets from the pool within a single
//! transaction without collateral. The contract:
//!   1. Records the pool's token balance before the loan.
//!   2. Transfers `amount` tokens to the receiver contract.
//!   3. Invokes `FlashLoanReceiver::execute` on the receiver, passing the
//!      loan parameters so the receiver can perform its arbitrage / liquidation
//!      logic and arrange repayment.
//!   4. Asserts that the pool's balance has been restored to at least
//!      `pre_balance + fee`, where `fee = ceil(amount * FEE_BPS / 10_000)`.
//!      The transaction reverts if the invariant is not satisfied.
//!
//! ### Fee
//! The default fee is 9 bps (0.09 %).  The admin can update it at any time.
//!
//! ### Liquidity (LP-share model)
//! Depositors receive share tokens proportional to their contribution.
//! Fees earned from loans stay in the pool, increasing the value of every
//! outstanding share.  Depositors withdraw by redeeming shares; the contract
//! pays out `shares * pool_balance / total_shares` tokens at the time of
//! redemption.  The admin has no special access to other depositors' funds.
//!
//! ### Receiver interface
//! The receiver contract must expose:
//! ```text
//! fn execute(env: Env, token: Address, amount: i128, fee: i128, data: Bytes);
//! ```
//! Inside `execute` the receiver must ensure that `amount + fee` tokens are
//! transferred back to the flash-loan contract before `execute` returns.

#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, token, Address, Bytes, Env, IntoVal,
    Symbol,
};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/// Default loan fee in basis points (9 bps = 0.09 %).
pub const DEFAULT_FEE_BPS: i128 = 9;

// ---------------------------------------------------------------------------
// TTL constants. ~1 ledger ≈ 5 seconds.
// ---------------------------------------------------------------------------

/// Instance TTL: pool config (ADMIN/TOKEN/FEE_BPS) is read on every call,
/// so a pool in active use renews well within a week.
const INSTANCE_TTL_THRESHOLD: u32 = 60_480; // ~3.5 days
const INSTANCE_TTL_EXTEND: u32 = 120_960; // ~7 days

/// Per-depositor persistent TTL: shares must outlive the depositor's absence.
const DEPOSITOR_TTL_THRESHOLD: u32 = 120_960; // ~7 days
const DEPOSITOR_TTL_EXTEND: u32 = 241_920; // ~14 days

// ---------------------------------------------------------------------------
// Storage keys
// ---------------------------------------------------------------------------

const ADMIN: Symbol = symbol_short!("ADMIN");
const TOKEN: Symbol = symbol_short!("TOKEN");
const FEE_BPS: Symbol = symbol_short!("FEE_BPS");
const TOTAL_SH: Symbol = symbol_short!("TOTAL_SH"); // total outstanding shares

/// Persistent key for a depositor's share balance.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Shares(Address),
}

// ---------------------------------------------------------------------------
// Contract types
// ---------------------------------------------------------------------------

/// Snapshot returned by `get_pool_info`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PoolInfo {
    pub admin: Address,
    pub token: Address,
    pub fee_bps: i128,
    pub total_shares: i128,
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct FlashLoanContract;

#[contractimpl]
impl FlashLoanContract {
    // -----------------------------------------------------------------------
    // Initialisation
    // -----------------------------------------------------------------------

    /// Initialise the flash-loan pool.
    ///
    /// * `admin` – address that can update the fee.
    /// * `token` – the Stellar/Soroban token contract address that the pool
    ///             lends out.
    pub fn initialize(env: Env, admin: Address, token: Address) {
        let storage = env.storage().instance();
        if storage.has(&ADMIN) {
            panic!("already initialized");
        }
        storage.set(&ADMIN, &admin);
        storage.set(&TOKEN, &token);
        storage.set(&FEE_BPS, &DEFAULT_FEE_BPS);
        storage.set(&TOTAL_SH, &0_i128);
        storage.extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);
    }

    // -----------------------------------------------------------------------
    // Core flash-loan
    // -----------------------------------------------------------------------

    /// Execute a flash loan.
    ///
    /// * `receiver` – contract that implements the flash-loan receiver
    ///                interface (`execute`).
    /// * `token`    – must match the pool's configured token.
    /// * `amount`   – number of tokens to borrow (must be > 0).
    /// * `data`     – arbitrary bytes forwarded to the receiver's `execute`.
    ///
    /// # Panics
    /// - `amount` is zero or negative.
    /// - `token` does not match the pool token.
    /// - The receiver does not return `amount + fee` tokens by the end of the
    ///   call (transaction reverts).
    pub fn flash_loan(env: Env, receiver: Address, token: Address, amount: i128, data: Bytes) {
        if amount <= 0 {
            panic!("amount must be > 0");
        }

        let storage = env.storage().instance();
        let pool_token: Address = storage.get(&TOKEN).unwrap();

        if token != pool_token {
            panic!("token mismatch");
        }

        let fee_bps: i128 = storage.get(&FEE_BPS).unwrap_or(DEFAULT_FEE_BPS);
        storage.extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);

        // fee = ceil(amount * fee_bps / 10_000)
        let fee = Self::compute_fee(amount, fee_bps);

        let contract_address = env.current_contract_address();
        let token_client = token::Client::new(&env, &token);

        // Record pre-loan balance
        let pre_balance = token_client.balance(&contract_address);

        // Transfer loan amount to receiver
        token_client.transfer(&contract_address, &receiver, &amount);

        // Invoke receiver callback — receiver must arrange repayment inside.
        // Signature expected on receiver: execute(token, amount, fee, data)
        let _: soroban_sdk::Val = env.invoke_contract(
            &receiver,
            &symbol_short!("execute"),
            (token.clone(), amount, fee, data).into_val(&env),
        );

        // Assert repayment invariant: balance must be >= pre_balance + fee
        let post_balance = token_client.balance(&contract_address);
        let required = pre_balance
            .checked_add(fee)
            .expect("balance overflow");

        if post_balance < required {
            panic!("flash loan not repaid");
        }

        // Emit flash_loan event
        env.events().publish(
            (symbol_short!("flash_loan"), receiver, token),
            (amount, fee),
        );
    }

    // -----------------------------------------------------------------------
    // Liquidity management (LP-share model)
    // -----------------------------------------------------------------------

    /// Deposit tokens into the pool.
    ///
    /// Any address can provide liquidity; auth is required from the depositor.
    /// The depositor receives shares proportional to their contribution:
    ///
    /// ```text
    /// new_shares = amount * total_shares / pool_balance   (pool non-empty)
    /// new_shares = amount                                  (first deposit)
    /// ```
    ///
    /// Shares are recorded in persistent storage and their TTL is extended
    /// on every deposit so the entry survives depositor inactivity.
    pub fn deposit(env: Env, depositor: Address, amount: i128) {
        depositor.require_auth();
        if amount <= 0 {
            panic!("amount must be > 0");
        }

        let inst = env.storage().instance();
        let token: Address = inst.get(&TOKEN).unwrap();
        inst.extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);

        let contract_address = env.current_contract_address();
        let token_client = token::Client::new(&env, &token);

        // Read state before the transfer so we price shares on the current pool.
        let pool_balance = token_client.balance(&contract_address);
        let total_shares: i128 = inst.get(&TOTAL_SH).unwrap_or(0);

        // Mint shares
        let new_shares: i128 = if total_shares == 0 || pool_balance == 0 {
            // First deposit: 1 share per token (bootstrap)
            amount
        } else {
            // shares = amount * total_shares / pool_balance  (floor is safe:
            // rounding down protects the pool from over-issuing shares)
            amount
                .checked_mul(total_shares)
                .expect("shares overflow")
                .checked_div(pool_balance)
                .expect("shares div by zero")
        };

        if new_shares <= 0 {
            panic!("deposit too small: would mint zero shares");
        }

        // Pull tokens from depositor
        token_client.transfer(&depositor, &contract_address, &amount);

        // Update total shares
        inst.set(&TOTAL_SH, &(total_shares + new_shares));

        // Update depositor's share balance in persistent storage
        let key = DataKey::Shares(depositor.clone());
        let pers = env.storage().persistent();
        let prev_shares: i128 = pers.get(&key).unwrap_or(0);
        pers.set(&key, &(prev_shares + new_shares));
        pers.extend_ttl(&key, DEPOSITOR_TTL_THRESHOLD, DEPOSITOR_TTL_EXTEND);

        // Emit deposit event
        env.events().publish(
            (symbol_short!("deposit"), depositor),
            (amount, new_shares),
        );
    }

    /// Withdraw tokens from the pool by redeeming shares.
    ///
    /// The depositor specifies how many of their shares to redeem.  The payout
    /// is `shares * pool_balance / total_shares` tokens — a pro-rata claim
    /// that includes any fees accrued since the deposit.
    ///
    /// # Panics
    /// - `shares` is zero or negative.
    /// - The caller owns fewer shares than requested.
    pub fn withdraw(env: Env, depositor: Address, shares: i128) {
        depositor.require_auth();
        if shares <= 0 {
            panic!("shares must be > 0");
        }

        let inst = env.storage().instance();
        let token: Address = inst.get(&TOKEN).unwrap();
        inst.extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);

        let contract_address = env.current_contract_address();
        let token_client = token::Client::new(&env, &token);

        let total_shares: i128 = inst.get(&TOTAL_SH).unwrap_or(0);

        // Validate depositor's share balance
        let pers = env.storage().persistent();
        let key = DataKey::Shares(depositor.clone());
        let owned_shares: i128 = pers.get(&key).unwrap_or(0);
        if shares > owned_shares {
            panic!("insufficient shares");
        }

        // payout = shares * pool_balance / total_shares  (floor: never overpay)
        let pool_balance = token_client.balance(&contract_address);
        let payout = shares
            .checked_mul(pool_balance)
            .expect("payout overflow")
            .checked_div(total_shares)
            .expect("total_shares is zero");

        if payout <= 0 {
            panic!("payout is zero");
        }

        // Burn shares
        let remaining = owned_shares - shares;
        if remaining == 0 {
            pers.remove(&key);
        } else {
            pers.set(&key, &remaining);
            pers.extend_ttl(&key, DEPOSITOR_TTL_THRESHOLD, DEPOSITOR_TTL_EXTEND);
        }
        inst.set(&TOTAL_SH, &(total_shares - shares));

        // Transfer payout to depositor
        token_client.transfer(&contract_address, &depositor, &payout);

        // Emit withdraw event
        env.events().publish(
            (symbol_short!("withdraw"), depositor),
            (payout, shares),
        );
    }

    // -----------------------------------------------------------------------
    // Admin – fee management
    // -----------------------------------------------------------------------

    /// Update the loan fee. Only callable by the admin.
    ///
    /// * `fee_bps` – new fee in basis points (0–10 000).
    pub fn set_fee(env: Env, fee_bps: i128) {
        if fee_bps < 0 || fee_bps > 10_000 {
            panic!("fee_bps must be between 0 and 10000");
        }

        let storage = env.storage().instance();
        let admin: Address = storage.get(&ADMIN).unwrap();
        admin.require_auth();

        storage.set(&FEE_BPS, &fee_bps);
        storage.extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);
    }

    // -----------------------------------------------------------------------
    // View functions
    // -----------------------------------------------------------------------

    /// Return pool configuration and total outstanding shares.
    pub fn get_pool_info(env: Env) -> PoolInfo {
        let storage = env.storage().instance();
        let info = PoolInfo {
            admin: storage.get(&ADMIN).unwrap(),
            token: storage.get(&TOKEN).unwrap(),
            fee_bps: storage.get(&FEE_BPS).unwrap_or(DEFAULT_FEE_BPS),
            total_shares: storage.get(&TOTAL_SH).unwrap_or(0),
        };
        storage.extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);
        info
    }

    /// Return the share balance of `depositor`.
    pub fn get_shares(env: Env, depositor: Address) -> i128 {
        let key = DataKey::Shares(depositor);
        let pers = env.storage().persistent();
        pers.get(&key).unwrap_or(0)
    }

    /// Compute the fee that would be charged for borrowing `amount` tokens.
    pub fn get_fee(env: Env, amount: i128) -> i128 {
        let storage = env.storage().instance();
        let fee_bps: i128 = storage.get(&FEE_BPS).unwrap_or(DEFAULT_FEE_BPS);
        storage.extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);
        Self::compute_fee(amount, fee_bps)
    }

    // -----------------------------------------------------------------------
    // Internal helpers
    // -----------------------------------------------------------------------

    /// `fee = ceil(amount * fee_bps / 10_000)`
    fn compute_fee(amount: i128, fee_bps: i128) -> i128 {
        if fee_bps == 0 {
            return 0;
        }
        let numerator = amount.checked_mul(fee_bps).expect("fee overflow");
        // ceiling division: (a + b - 1) / b
        numerator
            .checked_add(9_999)
            .expect("fee overflow")
            .checked_div(10_000)
            .expect("fee div by zero")
    }
}

#[cfg(test)]
mod test;
