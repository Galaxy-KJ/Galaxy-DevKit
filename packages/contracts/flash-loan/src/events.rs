//! Flash-loan lifecycle events. Topics are `(name, subject)` so indexers can
//! follow one receiver, depositor or admin while still filtering by action.

use soroban_sdk::{symbol_short, Address, Env, Symbol};

const INIT: Symbol = symbol_short!("init");
const LOAN: Symbol = symbol_short!("loan");
const FEE_SET: Symbol = symbol_short!("fee_set");
const DEPOSIT: Symbol = symbol_short!("deposit");
const WITHDRAW: Symbol = symbol_short!("withdraw");

/// Topics: `(init,)`. Data: `(admin, token)`.
pub fn init(env: &Env, admin: &Address, token: &Address) {
    env.events()
        .publish((INIT,), (admin.clone(), token.clone()));
}

/// Topics: `(loan, receiver)`. Data: `(receiver, amount, fee)`.
pub fn loan(env: &Env, receiver: &Address, amount: i128, fee: i128) {
    env.events().publish(
        (LOAN, receiver.clone()),
        (receiver.clone(), amount, fee),
    );
}

/// Topics: `(fee_set, admin)`. Data: `fee_bps`.
pub fn fee_set(env: &Env, admin: &Address, fee_bps: i128) {
    env.events()
        .publish((FEE_SET, admin.clone()), fee_bps);
}

/// Topics: `(deposit, depositor)`. Data: `(depositor, amount)`.
pub fn deposit(env: &Env, depositor: &Address, amount: i128) {
    env.events().publish(
        (DEPOSIT, depositor.clone()),
        (depositor.clone(), amount),
    );
}

/// Topics: `(withdraw, admin)`. Data: `(admin, amount)`.
pub fn withdraw(env: &Env, admin: &Address, amount: i128) {
    env.events()
        .publish((WITHDRAW, admin.clone()), (admin.clone(), amount));
}
