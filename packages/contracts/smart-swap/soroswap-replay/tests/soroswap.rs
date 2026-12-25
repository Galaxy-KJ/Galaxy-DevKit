//! Runs `smart-swap` against the deployed Soroswap router instead of `MockRouter`.
//!
//! `smart-swap` and `price-oracle` are the wasm built from this repository.
//! The Soroswap router, its XLM/USDC pair and the two tokens are the code and
//! storage deployed on mainnet, captured at one ledger into
//! `fixtures/soroswap-mainnet.json`. The tests replay that file offline:
//!
//! ```bash
//! # from packages/contracts
//! stellar contract build
//! cargo test --locked --manifest-path smart-swap/soroswap-replay/Cargo.toml
//! ```
//!
//! `refresh_fixture` reads mainnet again (read-only RPC) and rewrites the file
//! without checking amounts. The amounts expected below, and the ones in the
//! `smart-swap` README, change with the pool and are updated by hand afterwards:
//!
//! ```bash
//! cargo test --locked --manifest-path smart-swap/soroswap-replay/Cargo.toml -- --ignored
//! ```

use kanatoko::soroban_sdk::{token::TokenClient, vec, Address, Env, Error, IntoVal, Symbol, Vec};
use kanatoko::{mainnet, AutoRunner, ScenarioFork};

#[allow(clippy::too_many_arguments)]
mod smart_swap {
    use kanatoko::soroban_sdk;

    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/smart_swap.wasm");
}

mod price_oracle {
    use kanatoko::soroban_sdk;

    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/price_oracle.wasm");
}

use smart_swap::{SwapConditionType, SwapStatus};

const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/fixtures/soroswap-mainnet.json"
);

const ROUTER: &str = "CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH";
const XLM: &str = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
const USDC: &str = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

const ONE_XLM: i128 = 10_000_000;
const MAX_SLIPPAGE_BPS: u32 = 200;
/// The Soroswap router's own error code, passed through by `smart-swap`.
const ROUTER_INSUFFICIENT_OUTPUT_AMOUNT: u32 = 507;

struct Setup<'a> {
    env: &'a Env,
    swap: smart_swap::Client<'a>,
    router: Address,
    pair: Address,
    xlm: TokenClient<'a>,
    usdc: TokenClient<'a>,
    owner: Address,
    /// The pair's reserve ratio, pushed to the oracle as XLM/USDC.
    price: i128,
}

/// `smart-swap` initialized with this repository's oracle and the real router,
/// and an owner with 10,000 XLM and a USDC trustline.
fn setup<'a>(fork: &ScenarioFork<'a>) -> Setup<'a> {
    fork.mock_all_auths();
    let env = fork.env();
    let router = fork.contract(ROUTER);
    let xlm = TokenClient::new(env, &fork.contract(XLM));
    let usdc = TokenClient::new(env, &fork.contract(USDC));
    let pair: Address = fork.invoke(
        &router,
        "router_pair_for",
        (xlm.address.clone(), usdc.address.clone()),
    );

    let admin = fork.local_account("admin");
    let owner = fork.local_account("owner");
    fork.fund_local_account(&owner, 10_000 * 10_000_000);
    fork.invoke::<()>(&usdc.address, "trust", (owner.clone(),));

    let price = usdc.balance(&pair) * 1_000_000 / xlm.balance(&pair);
    let oracle = price_oracle::Client::new(env, &fork.deploy(price_oracle::WASM, ()));
    oracle.initialize(&admin);
    oracle.add_pusher(&admin, &admin);
    oracle.push_price(
        &admin,
        &Symbol::new(env, "XLM"),
        &Symbol::new(env, "USDC"),
        &price,
    );

    let swap = smart_swap::Client::new(env, &fork.deploy(smart_swap::WASM, ()));
    swap.initialize(&admin, &oracle.address, &router, &300, &50);

    Setup {
        env,
        swap,
        router,
        pair,
        xlm,
        usdc,
        owner,
        price,
    }
}

impl Setup<'_> {
    /// Deposits `amount` XLM, then stops mocking auth: what follows runs
    /// without a single signature, as a keeper transaction does.
    fn deposit(&self, amount: i128) -> u64 {
        let id = self.swap.create_swap_condition(
            &self.owner,
            &Symbol::new(self.env, "XLM"),
            &Symbol::new(self.env, "USDC"),
            &self.xlm.address,
            &self.usdc.address,
            &SwapConditionType::PriceAbove(self.price - 1),
            &amount,
            &0,
            &MAX_SLIPPAGE_BPS,
            &(self.env.ledger().timestamp() + 86_400),
        );
        assert_eq!(self.xlm.balance(&self.swap.address), amount);
        self.env.set_auths(&[]);
        id
    }

    fn quote(&self, amount: i128) -> i128 {
        let path = vec![
            self.env,
            self.xlm.address.clone(),
            self.usdc.address.clone(),
        ];
        let amounts: Vec<i128> = self.env.invoke_contract(
            &self.router,
            &Symbol::new(self.env, "router_get_amounts_out"),
            (amount, path).into_val(self.env),
        );
        amounts.last_unchecked()
    }
}

/// The pair, not the router, receives the deposit. `MockRouter` is its own
/// pair, so only here does the address in `authorize_as_current_contract`
/// have to be the pair's.
fn keeper_fills_a_condition(s: &Setup) {
    let amount = 100 * ONE_XLM;
    let pair_before = s.xlm.balance(&s.pair);
    let quote = s.quote(amount);
    let id = s.deposit(amount);

    let execution = s.swap.execute_swap_condition(&id).unwrap();

    assert_eq!(s.price, 120_515);
    assert_eq!(execution.actual_amount_out, 11_8906511);
    assert_eq!(execution.actual_amount_out, quote);
    assert_eq!(s.usdc.balance(&s.owner), quote);
    assert_eq!(s.xlm.balance(&s.pair) - pair_before, amount);
    assert_eq!(s.xlm.balance(&s.swap.address), 0);
    assert_eq!(s.usdc.balance(&s.swap.address), 0);
    assert_eq!(s.swap.get_condition(&id).status, SwapStatus::Executed);
}

/// Price impact alone can put a fill outside `max_slippage`. The router
/// refuses it, and the owner can still take the whole deposit back.
fn an_order_too_big_for_the_pool_can_be_cancelled(s: &Setup) {
    let amount = 1_000 * ONE_XLM;
    let quote = s.quote(amount);
    let before = s.xlm.balance(&s.owner);
    let id = s.deposit(amount);

    // 2% under the oracle price is 118.1047 USDC.
    assert_eq!(quote, 108_7426331);
    assert_eq!(
        s.swap.try_execute_swap_condition(&id),
        Err(Ok(Error::from_contract_error(
            ROUTER_INSUFFICIENT_OUTPUT_AMOUNT
        )))
    );
    assert_eq!(s.swap.get_condition(&id).status, SwapStatus::Active);
    assert_eq!(s.xlm.balance(&s.swap.address), amount);
    assert_eq!(s.usdc.balance(&s.owner), 0);

    s.env.mock_all_auths();
    s.swap.cancel_condition(&id, &s.owner);
    assert_eq!(s.xlm.balance(&s.owner), before);
}

/// Makes the calls of both tests without asserting amounts: the fixture is
/// saved only if the scenario passes, and the amounts move with the pool.
fn touch_ledger(s: &Setup, amount: i128) {
    s.quote(amount);
    let id = s.deposit(amount);
    let _ = s.swap.try_execute_swap_condition(&id);

    s.env.mock_all_auths();
    let _ = s.swap.try_cancel_condition(&id, &s.owner);
    s.xlm.balance(&s.pair);
    s.usdc.balance(&s.owner);
    s.usdc.balance(&s.swap.address);
}

fn soroswap() -> AutoRunner {
    mainnet().cache(FIXTURE)
}

#[test]
fn keeper_fills_a_condition_through_soroswap() {
    soroswap()
        .offline()
        .run(|fork| keeper_fills_a_condition(&setup(fork)))
        .unwrap();
}

#[test]
fn order_too_big_for_the_soroswap_pool_can_be_cancelled() {
    soroswap()
        .offline()
        .run(|fork| an_order_too_big_for_the_pool_can_be_cancelled(&setup(fork)))
        .unwrap();
}

#[test]
#[ignore = "reads mainnet and rewrites the fixture"]
fn refresh_fixture() {
    soroswap()
        .refresh()
        .run(|fork| {
            let s = setup(fork);
            for amount in [1_000 * ONE_XLM, 100 * ONE_XLM] {
                touch_ledger(&s, amount);
            }
        })
        .unwrap();
}
