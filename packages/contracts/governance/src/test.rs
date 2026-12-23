use soroban_sdk::{
    testutils::{storage::Instance as _, Address as _, Events as _, Ledger},
    token, Address, Env, FromVal, String, Symbol, Val, Vec,
    testutils::{storage::Instance as _, Address as _, Ledger},
    token, Address, Env, String,
};

use crate::{
    GovernanceContract, GovernanceContractClient, ProposalStatus, DEFAULT_VOTING_PERIOD_SECS,
    INSTANCE_TTL_EXTEND, INSTANCE_TTL_THRESHOLD,
};

const VOTING_PERIOD_SECS: u64 = DEFAULT_VOTING_PERIOD_SECS;

/// Events published by `contract` whose first topic is `name`.
fn events_named(env: &Env, contract: &Address, name: &str) -> Vec<(Vec<Val>, Val)> {
    let mut out = Vec::new(env);
    let expected = Symbol::new(env, name);
    for (c, topics, data) in env.events().all().iter() {
        if &c == contract
            && Symbol::from_val(env, &topics.get(0).unwrap()) == expected
        {
            out.push_back((topics, data));
        }
    }
    out
}

fn setup() -> (Env, GovernanceContractClient<'static>) {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register_contract(None, GovernanceContract);
    let client = GovernanceContractClient::new(&env, &contract_id);

    // Initialize the contract
    let admin = Address::generate(&env);
    let token = Address::generate(&env);
    client.initialize(&admin, &token, &VOTING_PERIOD_SECS, &1_000);
/// Test token: minting goes through the Stellar Asset admin client, transfers
/// and approvals through the SEP-41 client.
struct TestToken<'a> {
    env: Env,
    id: Address,
    client: token::Client<'a>,
    admin: token::StellarAssetClient<'a>,
}

impl TestToken<'_> {
    fn mint(&self, to: &Address, amount: &i128) {
        self.admin.mint(to, amount);
    }

    fn approve(&self, from: &Address, spender: &Address, amount: &i128, expiration_ledger: &u32) {
        self.client
            .approve(from, spender, amount, expiration_ledger);
    }

    fn balance(&self, id: &Address) -> i128 {
        self.client.balance(id)
    }

    /// Extends the token contract instance so it survives a jump of up to
    /// `ledgers` ledgers. TTL tests jump far ahead to exercise governance's
    /// own TTL, and the token must still be live when governance calls it.
    fn keep_alive(&self, ledgers: u32) {
        self.env.as_contract(&self.id, || {
            self.env.storage().instance().extend_ttl(ledgers, ledgers)
        });
    }
}

fn mint(env: &Env, token_client: &token::Client, to: &Address, amount: &i128) {
    token::StellarAssetClient::new(env, &token_client.address).mint(to, amount);
}

fn setup_with_token() -> (Env, GovernanceContractClient<'static>, token::Client<'static>) {
/// Approval expiry far enough out to survive the TTL tests' ledger jumps.
const LONG_EXPIRY: u32 = 3 * INSTANCE_TTL_EXTEND;

fn setup_with_token() -> (Env, GovernanceContractClient<'static>, TestToken<'static>) {
    let env = Env::default();
    env.ledger().with_mut(|li| li.sequence_number = 100);
    env.mock_all_auths();

    // Register a mock token contract
    let admin = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(admin.clone()).address();
    let token_client = token::Client::new(&env, &token_id);
    let token_id = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let token_client = TestToken {
        env: env.clone(),
        id: token_id.clone(),
        client: token::Client::new(&env, &token_id),
        admin: token::StellarAssetClient::new(&env, &token_id),
    };

    let contract_id = env.register_contract(None, GovernanceContract);
    let client = GovernanceContractClient::new(&env, &contract_id);

    // TTL tests measure from ledger 100, so initialize there.
    env.ledger().with_mut(|li| li.sequence_number = 100);

    // Initialize the contract with the token
    client.initialize(&admin, &token_id, &VOTING_PERIOD_SECS, &1_000);

    // Keep the test token alive across the long ledger jumps in the TTL
    // tests, just like the contract's own instance is kept alive.
    env.as_contract(&token_id, || {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_EXTEND, INSTANCE_TTL_EXTEND)
    });

    (env, client, token_client)
}

// ── Happy path ────────────────────────────────────────────────────────────

#[test]
fn test_lock_and_propose() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);

    // Mint tokens to proposer
    mint(&env, &token_client, &proposer, &500);

    // Approve contract to spend tokens
    token_client.approve(&proposer, &client.address, &500, &1_000_000);

    client.lock_tokens(&proposer, &500);

    let lock = client.get_lock(&proposer).unwrap();
    assert_eq!(lock.amount, 500);

    let action = String::from_str(&env, "transfer_treasury_100_USDC");
    let id = client.propose(&proposer, &action);
    assert_eq!(id, 0);

    let proposal = client.get_proposal(&id).unwrap();
    assert_eq!(proposal.status, ProposalStatus::Active);
    assert_eq!(proposal.votes_for, 0);
    assert_eq!(proposal.votes_against, 0);
}

#[test]
fn test_vote_for_and_against() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter_a = Address::generate(&env);
    let voter_b = Address::generate(&env);

    // Mint tokens
    mint(&env, &token_client, &proposer, &100);
    mint(&env, &token_client, &voter_a, &800);
    mint(&env, &token_client, &voter_b, &400);

    // Approve contract to spend tokens
    token_client.approve(&proposer, &client.address, &100, &1_000_000);
    token_client.approve(&voter_a, &client.address, &800, &1_000_000);
    token_client.approve(&voter_b, &client.address, &400, &1_000_000);

    client.lock_tokens(&proposer, &100);
    client.lock_tokens(&voter_a, &800);
    client.lock_tokens(&voter_b, &400);

    let action = String::from_str(&env, "upgrade_protocol_v2");
    let id = client.propose(&proposer, &action);

    client.vote(&voter_a, &id, &800, &true);
    client.vote(&voter_b, &id, &400, &false);

    let proposal = client.get_proposal(&id).unwrap();
    assert_eq!(proposal.votes_for, 800);
    assert_eq!(proposal.votes_against, 400);
}

#[test]
fn test_full_lifecycle_passes() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter = Address::generate(&env);
    let executor = Address::generate(&env);

    // Mint tokens
    mint(&env, &token_client, &proposer, &100);
    mint(&env, &token_client, &voter, &2_000);

    // Approve contract to spend tokens
    token_client.approve(&proposer, &client.address, &100, &1_000_000);
    token_client.approve(&voter, &client.address, &2_000, &1_000_000);

    client.lock_tokens(&proposer, &100);
    client.lock_tokens(&voter, &2_000);

    let id = client.propose(&proposer, &String::from_str(&env, "mint_rewards"));

    client.vote(&voter, &id, &2_000, &true);

    // Advance ledger past voting period.
    env.ledger().with_mut(|li| {
        li.timestamp += VOTING_PERIOD_SECS + 1;
    });

    client.finalize(&id);

    let proposal = client.get_proposal(&id).unwrap();
    assert_eq!(proposal.status, ProposalStatus::Passed);

    client.execute(&executor, &id);

    let proposal = client.get_proposal(&id).unwrap();
    assert_eq!(proposal.status, ProposalStatus::Executed);
}

#[test]
fn test_full_lifecycle_rejected_low_approval() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter_for = Address::generate(&env);
    let voter_against = Address::generate(&env);

    // Mint tokens
    mint(&env, &token_client, &proposer, &100);
    mint(&env, &token_client, &voter_for, &400);
    mint(&env, &token_client, &voter_against, &700);

    // Approve contract to spend tokens
    token_client.approve(&proposer, &client.address, &100, &1_000_000);
    token_client.approve(&voter_for, &client.address, &400, &1_000_000);
    token_client.approve(&voter_against, &client.address, &700, &1_000_000);

    client.lock_tokens(&proposer, &100);
    client.lock_tokens(&voter_for, &400);
    client.lock_tokens(&voter_against, &700);

    let id = client.propose(&proposer, &String::from_str(&env, "change_fee_params"));

    client.vote(&voter_for, &id, &400, &true);
    client.vote(&voter_against, &id, &700, &false);

    env.ledger().with_mut(|li| {
        li.timestamp += VOTING_PERIOD_SECS + 1;
    });

    client.finalize(&id);

    let proposal = client.get_proposal(&id).unwrap();
    assert_eq!(proposal.status, ProposalStatus::Rejected);
}

#[test]
fn test_full_lifecycle_rejected_below_quorum() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter = Address::generate(&env);

    // Mint tokens
    mint(&env, &token_client, &proposer, &100);
    mint(&env, &token_client, &voter, &100);

    // Approve contract to spend tokens
    token_client.approve(&proposer, &client.address, &100, &1_000_000);
    token_client.approve(&voter, &client.address, &100, &1_000_000);

    client.lock_tokens(&proposer, &100);
    client.lock_tokens(&voter, &100);

    let id = client.propose(&proposer, &String::from_str(&env, "minor_param_update"));

    // voter_for = 100 — below QUORUM_THRESHOLD of 1_000
    client.vote(&voter, &id, &100, &true);

    env.ledger().with_mut(|li| {
        li.timestamp += VOTING_PERIOD_SECS + 1;
    });

    client.finalize(&id);

    let proposal = client.get_proposal(&id).unwrap();
    assert_eq!(proposal.status, ProposalStatus::Rejected);
}

// ── Edge / error cases ────────────────────────────────────────────────────

#[test]
#[should_panic(expected = "proposer must lock tokens before creating a proposal")]
fn test_propose_without_lock_panics() {
    let (env, client, _token) = setup_with_token();
    let proposer = Address::generate(&env);
    client.propose(&proposer, &String::from_str(&env, "no_lock_action"));
}

#[test]
#[should_panic(expected = "voter has no locked tokens")]
fn test_vote_without_lock_panics() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter = Address::generate(&env);

    mint(&env, &token_client, &proposer, &500);
    token_client.approve(&proposer, &client.address, &500, &1_000_000);
    client.lock_tokens(&proposer, &500);

    let id = client.propose(&proposer, &String::from_str(&env, "action"));
    client.vote(&voter, &id, &100, &true);
}

#[test]
#[should_panic(expected = "voting weight exceeds locked token balance")]
fn test_vote_exceeds_lock_panics() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter = Address::generate(&env);

    mint(&env, &token_client, &proposer, &100);
    mint(&env, &token_client, &voter, &200);

    token_client.approve(&proposer, &client.address, &100, &1_000_000);
    token_client.approve(&voter, &client.address, &200, &1_000_000);

    client.lock_tokens(&proposer, &100);
    client.lock_tokens(&voter, &200);

    let id = client.propose(&proposer, &String::from_str(&env, "action"));
    client.vote(&voter, &id, &500, &true); // 500 > 200 locked
}

#[test]
#[should_panic(expected = "voting period has ended")]
fn test_vote_after_period_panics() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter = Address::generate(&env);

    mint(&env, &token_client, &proposer, &500);
    mint(&env, &token_client, &voter, &500);

    token_client.approve(&proposer, &client.address, &500, &1_000_000);
    token_client.approve(&voter, &client.address, &500, &1_000_000);

    client.lock_tokens(&proposer, &500);
    client.lock_tokens(&voter, &500);

    let id = client.propose(&proposer, &String::from_str(&env, "action"));

    env.ledger().with_mut(|li| {
        li.timestamp += VOTING_PERIOD_SECS + 1;
    });

    client.vote(&voter, &id, &500, &true);
}

#[test]
#[should_panic(expected = "voting period has not yet ended")]
fn test_finalize_before_period_ends_panics() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);

    mint(&env, &token_client, &proposer, &500);
    token_client.approve(&proposer, &client.address, &500, &1_000_000);
    client.lock_tokens(&proposer, &500);

    let id = client.propose(&proposer, &String::from_str(&env, "action"));
    client.finalize(&id);
}

#[test]
#[should_panic(expected = "proposal must be in Passed status to execute")]
fn test_execute_rejected_proposal_panics() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter = Address::generate(&env);
    let executor = Address::generate(&env);

    mint(&env, &token_client, &proposer, &100);
    mint(&env, &token_client, &voter, &100);

    token_client.approve(&proposer, &client.address, &100, &1_000_000);
    token_client.approve(&voter, &client.address, &100, &1_000_000);

    client.lock_tokens(&proposer, &100);
    client.lock_tokens(&voter, &100);

    let id = client.propose(&proposer, &String::from_str(&env, "action"));
    client.vote(&voter, &id, &100, &true); // quorum not met

    env.ledger().with_mut(|li| {
        li.timestamp += VOTING_PERIOD_SECS + 1;
    });

    client.finalize(&id);
    client.execute(&executor, &id); // status = Rejected → panic
}

#[test]
#[should_panic(expected = "proposal must be in Passed status to execute")]
fn test_execute_active_proposal_panics() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let executor = Address::generate(&env);

    mint(&env, &token_client, &proposer, &500);
    token_client.approve(&proposer, &client.address, &500, &1_000_000);
    client.lock_tokens(&proposer, &500);

    let id = client.propose(&proposer, &String::from_str(&env, "action"));
    client.execute(&executor, &id);
}

#[test]
fn test_accumulate_lock_tokens() {
    let (env, client, token_client) = setup_with_token();
    let voter = Address::generate(&env);

    mint(&env, &token_client, &voter, &1_000);
    token_client.approve(&voter, &client.address, &1_000, &1_000_000);

    client.lock_tokens(&voter, &300);
    client.lock_tokens(&voter, &700);

    let lock = client.get_lock(&voter).unwrap();
    assert_eq!(lock.amount, 1_000);
}

#[test]
fn test_unlock_tokens() {
    let (env, client, token_client) = setup_with_token();
    let voter = Address::generate(&env);

    mint(&env, &token_client, &voter, &500);
    token_client.approve(&voter, &client.address, &500, &1_000_000);

    client.lock_tokens(&voter, &500);
    client.unlock_tokens(&voter);

    assert!(client.get_lock(&voter).is_none());
}

#[test]
fn test_next_proposal_id_increments() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);

    mint(&env, &token_client, &proposer, &500);
    token_client.approve(&proposer, &client.address, &500, &1_000_000);
    client.lock_tokens(&proposer, &500);

    assert_eq!(client.next_proposal_id(), 0);
    client.propose(&proposer, &String::from_str(&env, "p1"));
    assert_eq!(client.next_proposal_id(), 1);
    client.propose(&proposer, &String::from_str(&env, "p2"));
    assert_eq!(client.next_proposal_id(), 2);
}

#[test]
fn test_get_vote_record() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter = Address::generate(&env);

    mint(&env, &token_client, &proposer, &100);
    mint(&env, &token_client, &voter, &600);

    token_client.approve(&proposer, &client.address, &100, &1_000_000);
    token_client.approve(&voter, &client.address, &600, &1_000_000);

    client.lock_tokens(&proposer, &100);
    client.lock_tokens(&voter, &600);

    let id = client.propose(&proposer, &String::from_str(&env, "action"));
    client.vote(&voter, &id, &600, &true);

    let record = client.get_vote(&voter, &id).unwrap();
    assert_eq!(record.weight, 600);
    assert!(record.support);
}

// ── Events ──────────────────────────────────────────────────────────────

#[test]
fn test_lifecycle_emits_documented_events() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter = Address::generate(&env);
    let executor = Address::generate(&env);

    // initialize
    let events = events_named(&env, &client.address, "init");
    assert_eq!(events.len(), 1);
    let (_, data) = events.get(0).unwrap();
    let (_, token, voting_period, quorum): (Address, Address, u64, i128) =
        FromVal::from_val(&env, &data);
    assert_eq!(token, token_client.address);
    assert_eq!(voting_period, VOTING_PERIOD_SECS);
    assert_eq!(quorum, 1_000);

    mint(&env, &token_client, &proposer, &100);
    mint(&env, &token_client, &voter, &1_000);
    token_client.approve(&proposer, &client.address, &100, &1_000_000);
    token_client.approve(&voter, &client.address, &1_000, &1_000_000);

    // lock_tokens
    client.lock_tokens(&proposer, &100);
    let events = events_named(&env, &client.address, "tokens_locked");
    assert_eq!(events.len(), 1);
    let (topics, data) = events.get(0).unwrap();
    assert_eq!(Address::from_val(&env, &topics.get(1).unwrap()), proposer);
    let (voter_addr, amount, new_total): (Address, i128, i128) =
        FromVal::from_val(&env, &data);
    assert_eq!((voter_addr, amount, new_total), (proposer.clone(), 100, 100));

    // propose
    let action = String::from_str(&env, "mint_rewards");
    let id = client.propose(&proposer, &action);
    let events = events_named(&env, &client.address, "proposal_created");
    assert_eq!(events.len(), 1);
    let (topics, data) = events.get(0).unwrap();
    assert_eq!(Address::from_val(&env, &topics.get(1).unwrap()), proposer);
    let (event_id, event_proposer, event_action, _, voting_ends_at): (
        u32,
        Address,
        String,
        u64,
        u64,
    ) = FromVal::from_val(&env, &data);
    assert_eq!(event_id, id);
    assert_eq!(event_proposer, proposer);
    assert_eq!(event_action, action);
    assert_eq!(voting_ends_at, VOTING_PERIOD_SECS);

    // vote
    client.lock_tokens(&voter, &1_000);
    client.vote(&voter, &id, &1_000, &true);
    let events = events_named(&env, &client.address, "vote_cast");
    assert_eq!(events.len(), 1);
    let (topics, data) = events.get(0).unwrap();
    assert_eq!(Address::from_val(&env, &topics.get(1).unwrap()), voter);
    let (event_id, event_voter, weight, support): (u32, Address, i128, bool) =
        FromVal::from_val(&env, &data);
    assert_eq!((event_id, event_voter, weight, support), (id, voter.clone(), 1_000, true));

    // finalize
    env.ledger().with_mut(|li| {
        li.timestamp += VOTING_PERIOD_SECS + 1;
    });
    client.finalize(&id);
    let events = events_named(&env, &client.address, "proposal_finalized");
    assert_eq!(events.len(), 1);
    let (topics, data) = events.get(0).unwrap();
    assert_eq!(u32::from_val(&env, &topics.get(1).unwrap()), id);
    let (status, votes_for, votes_against): (ProposalStatus, i128, i128) =
        FromVal::from_val(&env, &data);
    assert_eq!((status, votes_for, votes_against), (ProposalStatus::Passed, 1_000, 0));

    // execute
    client.execute(&executor, &id);
    let events = events_named(&env, &client.address, "proposal_executed");
    assert_eq!(events.len(), 1);
    let (topics, data) = events.get(0).unwrap();
    assert_eq!(Address::from_val(&env, &topics.get(1).unwrap()), executor);
    let (event_id, event_executor, event_proposer, event_action): (
        u32,
        Address,
        Address,
        String,
    ) = FromVal::from_val(&env, &data);
    assert_eq!(event_id, id);
    assert_eq!(event_executor, executor);
    assert_eq!(event_proposer, proposer);
    assert_eq!(event_action, action);

    // unlock_tokens
    client.unlock_tokens(&voter);
    let events = events_named(&env, &client.address, "tokens_unlocked");
    assert_eq!(events.len(), 1);
    let (topics, data) = events.get(0).unwrap();
    assert_eq!(Address::from_val(&env, &topics.get(1).unwrap()), voter);
    let (event_voter, amount): (Address, i128) = FromVal::from_val(&env, &data);
    assert_eq!((event_voter, amount), (voter, 1_000));
}

// ── TTL — instance storage survivability and exact boundary behavior ──────

#[test]
fn test_lock_tokens_extends_instance_ttl() {
    let (env, client, token_client) = setup_with_token();
    env.ledger().with_mut(|li| li.sequence_number = 100);
    let voter = Address::generate(&env);

    mint(&env, &token_client, &voter, &500);
    token_client.approve(&voter, &client.address, &500, &1_000_000);

    client.lock_tokens(&voter, &500);

    let ttl = env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_TTL_EXTEND);
}

#[test]
fn test_instance_ttl_survives_past_initial_threshold_via_propose() {
    let (env, client, token_client) = setup_with_token();
    env.ledger().with_mut(|li| li.sequence_number = 100);
    let proposer = Address::generate(&env);

    mint(&env, &token_client, &proposer, &500);
    token_client.approve(&proposer, &client.address, &500, &1_000_000);
    client.lock_tokens(&proposer, &500);

    env.ledger()
        .with_mut(|li| li.sequence_number = 100 + INSTANCE_TTL_EXTEND - 1);
    client.propose(&proposer, &String::from_str(&env, "keep alive"));

    let ttl = env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_TTL_EXTEND);
}

#[test]
fn test_instance_ttl_boundary_behavior() {
    let (env, client, token_client) = setup_with_token();
    env.ledger().with_mut(|li| li.sequence_number = 100);
    let voter = Address::generate(&env);

    mint(&env, &token_client, &voter, &1_000);
    token_client.approve(&voter, &client.address, &1_000_000, &1_000_000);
    token_client.mint(&voter, &502);
    token_client.approve(&voter, &client.address, &502, &LONG_EXPIRY);
    token_client.keep_alive(INSTANCE_TTL_EXTEND);
    client.lock_tokens(&voter, &500);

    let just_before_threshold = 100 + (INSTANCE_TTL_EXTEND - INSTANCE_TTL_THRESHOLD - 1);
    env.ledger()
        .with_mut(|li| li.sequence_number = just_before_threshold);
    client.lock_tokens(&voter, &1);
    let ttl = env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert_eq!(
        ttl,
        INSTANCE_TTL_THRESHOLD + 1,
        "must not re-extend before threshold"
    );

    env.ledger()
        .with_mut(|li| li.sequence_number = just_before_threshold + 1);
    client.lock_tokens(&voter, &1);
    let ttl = env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_TTL_EXTEND, "must re-extend at/past threshold");
}

#[test]
fn test_finalize_and_execute_extend_instance_ttl() {
    let (env, client, token_client) = setup_with_token();
    env.ledger().with_mut(|li| li.sequence_number = 100);
    let proposer = Address::generate(&env);
    let voter = Address::generate(&env);
    let executor = Address::generate(&env);

    mint(&env, &token_client, &proposer, &100);
    mint(&env, &token_client, &voter, &2_000);

    token_client.approve(&proposer, &client.address, &100, &1_000_000);
    token_client.approve(&voter, &client.address, &2_000, &1_000_000);

    client.lock_tokens(&proposer, &100);
    client.lock_tokens(&voter, &2_000);
    let id = client.propose(&proposer, &String::from_str(&env, "mint_rewards"));
    client.vote(&voter, &id, &2_000, &true);

    env.ledger().with_mut(|li| {
        li.timestamp += VOTING_PERIOD_SECS + 1;
        li.sequence_number = 100 + INSTANCE_TTL_EXTEND - 1;
    });
    client.finalize(&id);
    let ttl = env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_TTL_EXTEND);

    env.ledger()
        .with_mut(|li| li.sequence_number += INSTANCE_TTL_EXTEND - 1);
    client.execute(&executor, &id);
    let ttl = env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_TTL_EXTEND);
}

#[test]
fn test_unlock_tokens_extends_instance_ttl() {
    let (env, client, token_client) = setup_with_token();
    env.ledger().with_mut(|li| li.sequence_number = 100);
    let voter = Address::generate(&env);

    mint(&env, &token_client, &voter, &500);
    token_client.approve(&voter, &client.address, &500, &1_000_000);
    client.lock_tokens(&voter, &500);
    token_client.keep_alive(INSTANCE_TTL_EXTEND);

    env.ledger()
        .with_mut(|li| li.sequence_number = 100 + INSTANCE_TTL_EXTEND - 1);
    client.unlock_tokens(&voter);

    let ttl = env.as_contract(&client.address, || env.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_TTL_EXTEND);
}

// ── Security tests for token escrow ───────────────────────────────────────

#[test]
#[should_panic(expected = "lock amount must be positive")]
fn test_lock_zero_amount_panics() {
    let (env, client, _token) = setup_with_token();
    let voter = Address::generate(&env);

    client.lock_tokens(&voter, &0);
}

#[test]
#[should_panic(expected = "cannot unlock tokens while having active votes")]
fn test_unlock_during_active_vote_panics() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter = Address::generate(&env);

    mint(&env, &token_client, &proposer, &100);
    mint(&env, &token_client, &voter, &500);

    token_client.approve(&proposer, &client.address, &100, &1_000_000);
    token_client.approve(&voter, &client.address, &500, &1_000_000);

    client.lock_tokens(&proposer, &100);
    client.lock_tokens(&voter, &500);

    let id = client.propose(&proposer, &String::from_str(&env, "action"));
    client.vote(&voter, &id, &500, &true);

    // Try to unlock while vote is still active - should panic
    client.unlock_tokens(&voter);
}

#[test]
fn test_unlock_after_finalization_succeeds() {
    let (env, client, token_client) = setup_with_token();
    let proposer = Address::generate(&env);
    let voter = Address::generate(&env);

    mint(&env, &token_client, &proposer, &100);
    mint(&env, &token_client, &voter, &500);

    token_client.approve(&proposer, &client.address, &100, &1_000_000);
    token_client.approve(&voter, &client.address, &500, &1_000_000);

    client.lock_tokens(&proposer, &100);
    client.lock_tokens(&voter, &500);

    let id = client.propose(&proposer, &String::from_str(&env, "action"));
    client.vote(&voter, &id, &500, &true);

    // Advance ledger past voting period
    env.ledger().with_mut(|li| {
        li.timestamp += VOTING_PERIOD_SECS + 1;
    });

    client.finalize(&id);

    // Now unlock should succeed
    client.unlock_tokens(&voter);
    assert!(client.get_lock(&voter).is_none());
}

#[test]
fn test_balances_return_after_unlock() {
    let (env, client, token_client) = setup_with_token();
    let voter = Address::generate(&env);

    let initial_balance = 1000;
    let lock_amount = 500;

    mint(&env, &token_client, &voter, &initial_balance);
    token_client.approve(&voter, &client.address, &lock_amount, &1_000_000);

    let balance_before_lock = token_client.balance(&voter);
    assert_eq!(balance_before_lock, initial_balance);

    client.lock_tokens(&voter, &lock_amount);

    let balance_after_lock = token_client.balance(&voter);
    assert_eq!(balance_after_lock, initial_balance - lock_amount);

    client.unlock_tokens(&voter);

    let balance_after_unlock = token_client.balance(&voter);
    assert_eq!(balance_after_unlock, initial_balance);
}

#[test]
#[should_panic(expected = "contract already initialized")]
fn test_initialize_twice_panics() {
    let (env, client, _token) = setup_with_token();
    let admin = Address::generate(&env);
    let token = Address::generate(&env);

    client.initialize(&admin, &token, &VOTING_PERIOD_SECS, &1_000);
}
