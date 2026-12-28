//! Yield-vault lifecycle events. Topics are `(name, subject)` so indexers can
//! follow one depositor, owner or admin while still filtering by action.

use soroban_sdk::{symbol_short, Address, Env, Symbol, Vec};

use crate::StrategyAllocation;

const INIT: Symbol = symbol_short!("init");
const DEPOSIT: Symbol = symbol_short!("deposit");
const WITHDRAW: Symbol = symbol_short!("withdraw");
const HARVEST: Symbol = symbol_short!("harvest");

/// Topics: `(init,)`. Data: `(admin, asset)`.
pub fn init(env: &Env, admin: &Address, asset: &Address) {
    env.events()
        .publish((INIT,), (admin.clone(), asset.clone()));
}

/// Topics: `(deposit, depositor)`. Data: `(depositor, amount, shares)`.
pub fn deposit(env: &Env, depositor: &Address, amount: u64, shares: u64) {
    env.events().publish(
        (DEPOSIT, depositor.clone()),
        (depositor.clone(), amount, shares),
    );
}

/// Topics: `(withdraw, owner)`. Data: `(owner, shares, assets_returned)`.
pub fn withdraw(env: &Env, owner: &Address, shares: u64, assets_returned: u64) {
    env.events().publish(
        (WITHDRAW, owner.clone()),
        (owner.clone(), shares, assets_returned),
    );
}

/// Topics: `(harvest, admin)`. Data: `(admin, yield_amount, total_assets)`.
pub fn harvest(env: &Env, admin: &Address, yield_amount: u64, total_assets: u64) {
    env.events().publish(
        (HARVEST, admin.clone()),
        (admin.clone(), yield_amount, total_assets),
    );
}

/// Topics: `(strategies_set, admin)`. Data: `strategies`.
pub fn strategies_set(env: &Env, admin: &Address, strategies: &Vec<StrategyAllocation>) {
    env.events().publish(
        (Symbol::new(env, "strategies_set"), admin.clone()),
        strategies.clone(),
    );
}
