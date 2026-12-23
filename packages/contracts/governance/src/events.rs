//! Governance lifecycle events. Topics are `(name, subject)` so indexers can
//! follow one proposer, voter or executor while still filtering by action.

use soroban_sdk::{symbol_short, Address, Env, String, Symbol};

use crate::ProposalStatus;

const INIT: Symbol = symbol_short!("init");

fn action(env: &Env, name: &str) -> Symbol {
    Symbol::new(env, name)
}

/// Topics: `(init,)`. Data: `(admin, token, voting_period, quorum)`.
pub fn init(env: &Env, admin: &Address, token: &Address, voting_period: u64, quorum: i128) {
    env.events().publish(
        (INIT,),
        (admin.clone(), token.clone(), voting_period, quorum),
    );
}

/// Topics: `(proposal_created, proposer)`. Data:
/// `(proposal_id, proposer, action, created_at, voting_ends_at)`.
pub fn proposal_created(
    env: &Env,
    proposer: &Address,
    proposal_id: u32,
    proposal_action: &String,
    created_at: u64,
    voting_ends_at: u64,
) {
    env.events().publish(
        (action(env, "proposal_created"), proposer.clone()),
        (
            proposal_id,
            proposer.clone(),
            proposal_action.clone(),
            created_at,
            voting_ends_at,
        ),
    );
}

/// Topics: `(vote_cast, voter)`. Data:
/// `(proposal_id, voter, weight, support)`.
pub fn vote_cast(
    env: &Env,
    voter: &Address,
    proposal_id: u32,
    weight: i128,
    support: bool,
) {
    env.events().publish(
        (action(env, "vote_cast"), voter.clone()),
        (proposal_id, voter.clone(), weight, support),
    );
}

/// Topics: `(proposal_finalized, proposal_id)`. Data:
/// `(status, votes_for, votes_against)`.
pub fn proposal_finalized(
    env: &Env,
    proposal_id: u32,
    status: &ProposalStatus,
    votes_for: i128,
    votes_against: i128,
) {
    env.events().publish(
        (action(env, "proposal_finalized"), proposal_id),
        (status.clone(), votes_for, votes_against),
    );
}

/// Topics: `(proposal_executed, executor)`. Data:
/// `(proposal_id, executor, proposer, action)`.
pub fn proposal_executed(
    env: &Env,
    executor: &Address,
    proposal_id: u32,
    proposer: &Address,
    proposal_action: &String,
) {
    env.events().publish(
        (action(env, "proposal_executed"), executor.clone()),
        (
            proposal_id,
            executor.clone(),
            proposer.clone(),
            proposal_action.clone(),
        ),
    );
}

/// Topics: `(tokens_locked, voter)`. Data: `(voter, amount, new_total)`.
pub fn tokens_locked(env: &Env, voter: &Address, amount: i128, new_total: i128) {
    env.events().publish(
        (action(env, "tokens_locked"), voter.clone()),
        (voter.clone(), amount, new_total),
    );
}

/// Topics: `(tokens_unlocked, voter)`. Data: `(voter, amount)`.
pub fn tokens_unlocked(env: &Env, voter: &Address, amount: i128) {
    env.events().publish(
        (action(env, "tokens_unlocked"), voter.clone()),
        (voter.clone(), amount),
    );
}
